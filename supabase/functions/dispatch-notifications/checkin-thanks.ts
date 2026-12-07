import {
  authenticated,
  eventAdmin,
  json,
  service,
  workerAuthorized,
  ProviderDefinitiveError,
  ProviderUncertainError,
} from "../_shared/http.ts";
import {
  provider,
  resendPayloadHash,
  type Delivery,
} from "../_shared/providers.ts";
import {
  thanksTemplate,
  thanksImageValid,
} from "../_shared/checkin-thanks-content.ts";
export const thanksDependencies = {
  service,
  authenticated,
  eventAdmin,
  workerAuthorized,
  provider,
  base: () => Deno.env.get("SUPABASE_URL") || "",
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  configured: () =>
    !!(
      Deno.env.get("EMAIL_PROVIDER") === "resend" &&
      Deno.env.get("EMAIL_API_KEY") &&
      Deno.env.get("EMAIL_FROM")
    ),
};
type DB = ReturnType<typeof service>;
type Job = {
  id: string;
  event_id: string;
  attempts: number;
  locked_at: string;
  idempotency_key: string;
};
export async function thanksWork(
  db: DB,
  action: string,
  args: Record<string, unknown> = {},
) {
  const r = await db.rpc("checkin_thanks_work", { p_action: action, ...args });
  if (r.error) throw Error("thanks persistence failed");
  return r.data;
}
export async function thanksArtwork(url: string, deps = thanksDependencies) {
  if (!url || !thanksImageValid(url, deps.base())) return "";
  try {
    const r = await deps.fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const reader = r.body?.getReader();
    if (
      !r.ok ||
      !/^image\/(png|jpeg)(?:;|$)/i.test(r.headers.get("content-type") || "")
    ) {
      await r.body?.cancel();
      return "";
    }
    if (!reader) return "";
    let prefix = new Uint8Array();
    try {
      while (prefix.length < 8) {
        const n = await reader.read();
        if (n.done) break;
        const next = new Uint8Array(
          prefix.length + Math.min(8, n.value.length),
        );
        next.set(prefix);
        next.set(n.value.subarray(0, 8), prefix.length);
        prefix = next;
      }
    } finally {
      await reader.cancel();
    }
    return [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => prefix[i] === v) ||
      (prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255)
      ? url
      : "";
  } catch {
    return "";
  }
}
export async function deliverThanks(
  db: DB,
  job: Job,
  deps = thanksDependencies,
) {
  const lease = {
    p_event: job.event_id,
    p_job: job.id,
    p_attempt: job.attempts,
    p_lease: job.locked_at,
  };
  let admission: string | null = null;
  const finish = async (
    status: string,
    reason: string | null = null,
    providerId?: string,
  ) => {
    const r = await thanksWork(db, "FINISH", {
      ...lease,
      p_payload: { status, reason, admission, provider_id: providerId || null },
    });
    if (!r?.ready) throw Error("thanks result not recorded");
  };
  try {
    const data = await thanksWork(db, "PEEK", lease);
    if (!data?.ready) return "skipped";
    if (!deps.configured()) {
      await finish("retry", "Provider de e-mail não configurado");
      return "retry";
    }
    const image = await thanksArtwork(data.image_url, deps);
    const mail = thanksTemplate(data.subject, data.body, data.name, image);
    const d: Delivery = {
      id: job.id,
      key: job.idempotency_key,
      title: mail.title,
      body: mail.text,
      html: mail.html,
      email: data.email,
      whatsapp: "",
      tokens: [],
    };
    const start = await thanksWork(db, "START", {
      ...lease,
      p_payload: { hash: await resendPayloadHash(d) },
    });
    if (!start?.ready) return "skipped";
    if (
      typeof start.admission !== "string" ||
      !Number.isFinite(Date.parse(start.admission))
    )
      throw Error("invalid admission");
    admission = start.admission;
    const result = await deps.provider("EMAIL").send(d);
    if (result.status !== "sent") {
      await finish("retry", "Provider não realizou o envio");
      return "retry";
    }
    await finish("sent", null, result.providerId);
    return "sent";
  } catch (e) {
    const status =
      e instanceof ProviderUncertainError && e.status === 429
        ? "retry"
        : e instanceof ProviderDefinitiveError
          ? "failed"
          : admission
            ? "uncertain"
            : "retry";
    try {
      await finish(
        status,
        status === "uncertain"
          ? "Resultado indeterminado; não reenviar"
          : status === "failed"
            ? "Provedor rejeitou o envio"
            : "Falha temporária; nova tentativa segura",
      );
    } catch {
      /* admitted lease remains fail-closed */
    }
    return status;
  }
}
export function thanksHandler(deps = thanksDependencies) {
  return async (request: Request, body: Record<string, unknown>) => {
    const db = deps.service();
    if (body.checkin_thanks_tick === true) {
      let worker = deps.workerAuthorized(request);
      if (!worker && request.headers.has("x-worker-secret")) {
        const r = await db.rpc("notification_worker_authorized", {
          p_secret: request.headers.get("x-worker-secret"),
        });
        worker = !r.error && r.data === true;
      }
      if (!worker) return json({ error: "unauthorized" }, 401);
      const jobs = await thanksWork(db, "CLAIM");
      const counts: Record<string, number> = {
        sent: 0,
        failed: 0,
        retry: 0,
        uncertain: 0,
        skipped: 0,
      };
      const budget = Date.now() + 65000;
      for (let i = 0; i < jobs.length; i++) {
        if (Date.now() >= budget) {
          await db.rpc("release_notification_claims", {
            p_claims: jobs
              .slice(i)
              .map((j: Job) => ({
                id: j.id,
                attempts: j.attempts,
                locked_at: j.locked_at,
              })),
          });
          break;
        }
        counts[await deliverThanks(db, jobs[i], deps)]++;
      }
      return json(counts);
    }
    if (
      typeof body.event_id !== "string" ||
      !["PREVIEW", "TEST", "STATUS"].includes(String(body.checkin_thanks))
    )
      return json({ error: "invalid thanks request" }, 400);
    let actor;
    try {
      await deps.eventAdmin(request, body.event_id);
      actor = await deps.authenticated(request);
    } catch {
      return json({ error: "unauthorized" }, 403);
    }
    const args = { p_event: body.event_id, p_payload: { actor: actor.id } };
    const cfg = await thanksWork(db, "CONFIG", args);
    if (!cfg) return json({ error: "configuration unavailable" }, 503);
    if (body.checkin_thanks === "STATUS")
      return json({ provider_ready: deps.configured() });
    const mail = thanksTemplate(
      cfg.subject,
      cfg.body,
      typeof body.name === "string"
        ? body.name.slice(0, 120)
        : "Convidado de teste",
      await thanksArtwork(cfg.image_url, deps),
    );
    if (body.checkin_thanks === "PREVIEW") return json(mail);
    if (
      typeof body.email !== "string" ||
      body.email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email) ||
      typeof body.request_id !== "string" ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.request_id)
    )
      return json({ error: "invalid test" }, 400);
    if (!deps.configured()) return json({ status: "not_configured" });
    const reserve = await thanksWork(db, "TEST_RESERVE", {
      p_event: body.event_id,
      p_payload: { actor: actor.id, request: body.request_id },
    });
    if (!reserve.reserved) return json({ status: "already_requested" });
    try {
      const r = await deps
        .provider("EMAIL")
        .send({
          id: body.request_id,
          key: `checkin-thanks-test:${body.event_id}:${body.request_id}`,
          title: mail.title,
          body: mail.text,
          html: mail.html,
          email: body.email,
          whatsapp: "",
          tokens: [],
        });
      return json({
        status: r.status === "sent" ? "accepted" : "not_configured",
      });
    } catch (e) {
      return json({
        status: e instanceof ProviderDefinitiveError ? "failed" : "uncertain",
      });
    }
  };
}
