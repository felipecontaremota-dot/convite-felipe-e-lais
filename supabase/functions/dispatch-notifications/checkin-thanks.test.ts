import {
  deliverThanks,
  thanksHandler,
  thanksArtwork,
  thanksDependencies,
} from "./checkin-thanks.ts";
import {
  ProviderDefinitiveError,
  ProviderUncertainError,
} from "../_shared/http.ts";
import {
  thanksSubject,
  thanksBody,
} from "../_shared/checkin-thanks-content.ts";
const job = {
  id: crypto.randomUUID(),
  event_id: crypto.randomUUID(),
  attempts: 1,
  locked_at: new Date().toISOString(),
  idempotency_key: "individual-stable-key",
};
const assert = (v: unknown, message = "assertion") => {
  if (!v) throw Error(message);
};
function fixture(mode = "sent") {
  const calls: { a: string; p: any }[] = [],
    sent: any[] = [];
  let ready = true;
  const cfg = {
    subject: thanksSubject,
    body: thanksBody,
    name: "Felipe de Sousa",
    email: "individual@example.test",
    image_url: "",
  };
  const db = {
    rpc: async (n: string, p: any) => {
      calls.push({ a: n, p });
      if (n === "notification_worker_authorized")
        return { data: mode !== "unauthorized", error: null };
      if (n !== "checkin_thanks_work") return { data: true, error: null };
      return {
        data:
          p.p_action === "CLAIM"
            ? [job]
            : p.p_action === "CONFIG"
              ? cfg
              : p.p_action === "TEST_RESERVE"
                ? { reserved: true }
                : { ...cfg, ready, admission: "2026-12-15T19:00:01Z" },
        error: null,
      };
    },
  } as any;
  const deps = {
    ...thanksDependencies,
    service: () => db,
    configured: () => mode !== "disabled",
    base: () => "https://example.supabase.co",
    authenticated: async () => ({ id: crypto.randomUUID() }) as any,
    eventAdmin: async () => {
      if (mode === "unauthorized") throw Error("denied");
    },
    workerAuthorized: () => mode !== "unauthorized",
    fetch: async () =>
      new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), {
        headers: { "content-type": "image/png" },
      }),
    provider: () => ({
      send: async (d: any) => {
        sent.push(d);
        if (mode === "timeout") throw new ProviderUncertainError();
        if (mode === "429") throw new ProviderUncertainError(429);
        if (mode === "400") throw new ProviderDefinitiveError(400);
        if (mode === "crash") throw Error("lost response");
        return {
          status: "sent" as const,
          provider: "resend",
          providerId: "accepted-id",
        };
      },
    }),
  };
  return {
    calls,
    sent,
    db,
    deps,
    setReady: (v: boolean) => {
      ready = v;
    },
  };
}
Deno.test(
  "individual email and first name use exact shared renderer and provider key",
  async () => {
    const f = fixture();
    assert((await deliverThanks(f.db, job, f.deps)) === "sent");
    assert(f.sent[0].email === "individual@example.test");
    assert(f.sent[0].key === job.idempotency_key);
    assert(f.sent[0].body.startsWith("Olá, Felipe!"));
    const finish = f.calls.find((c) => c.p?.p_action === "FINISH");
    assert(finish?.p.p_payload.provider_id === "accepted-id");
    assert(!JSON.stringify(f.calls).includes("Felipe de Sousa"));
  },
);
Deno.test("cancelled or disabled admission does not call Resend", async () => {
  const f = fixture();
  f.setReady(false);
  await deliverThanks(f.db, job, f.deps);
  assert(!f.sent.length);
});
for (const [mode, status] of [
  ["timeout", "uncertain"],
  ["crash", "uncertain"],
  ["400", "failed"],
  ["429", "retry"],
  ["disabled", "retry"],
])
  Deno.test(`provider ${mode} classified ${status}`, async () => {
    const f = fixture(mode);
    assert((await deliverThanks(f.db, job, f.deps)) === status);
    assert(
      f.calls.find((c) => c.p?.p_action === "FINISH")?.p.p_payload.status ===
        status,
    );
    if (mode === "disabled") assert(!f.sent.length);
  });
Deno.test(
  "unavailable or foreign image omitted, valid PNG allowed",
  async () => {
    const f = fixture();
    assert((await thanksArtwork("", f.deps)) === "");
    const u =
      "https://example.supabase.co/storage/v1/object/public/convites-assets/a.png";
    assert((await thanksArtwork(u, f.deps)) === u);
    assert(
      (await thanksArtwork(u, {
        ...f.deps,
        fetch: async () => new Response("broken", { status: 404 }),
      })) === "",
    );
    assert((await thanksArtwork("https://evil.test/a.png", f.deps)) === "");
  },
);
Deno.test(
  "test works independently of automatic switch and never claims a guest job",
  async () => {
    const f = fixture();
    const r = await thanksHandler(f.deps)(
      new Request("https://example.test", { method: "POST" }),
      {
        event_id: job.event_id,
        checkin_thanks: "TEST",
        email: "controlled@example.test",
        name: "Teste Fictício",
        request_id: crypto.randomUUID(),
      },
    );
    assert(r.status === 200);
    assert((await r.json()).status === "accepted");
    assert(f.sent[0].email === "controlled@example.test");
    assert(f.sent[0].key.startsWith("checkin-thanks-test:"));
    assert(
      !f.calls.some((c) =>
        ["CLAIM", "START", "FINISH"].includes(c.p?.p_action),
      ),
    );
  },
);
Deno.test("preview never sends or modifies a recipient", async () => {
  const f = fixture();
  const r = await thanksHandler(f.deps)(
    new Request("https://example.test", { method: "POST" }),
    { event_id: job.event_id, checkin_thanks: "PREVIEW" },
  );
  assert((await r.json()).html.includes("Felipe &amp; Laís"));
  assert(!f.sent.length);
  assert(f.calls.length === 1);
});
Deno.test(
  "CEREMONIALIST/guest cannot preview, test or inspect provider",
  async () => {
    for (const a of ["PREVIEW", "TEST", "STATUS"]) {
      const f = fixture("unauthorized");
      assert(
        (
          await thanksHandler(f.deps)(
            new Request("https://example.test", { method: "POST" }),
            { event_id: job.event_id, checkin_thanks: a },
          )
        ).status === 403,
      );
      assert(!f.calls.length);
      assert(!f.sent.length);
    }
  },
);
Deno.test(
  "private tick runs only transactional queue and never scheduler, Push or modal",
  async () => {
    const f = fixture();
    assert(
      (
        await thanksHandler(f.deps)(
          new Request("https://example.test", { method: "POST" }),
          { checkin_thanks_tick: true },
        )
      ).status === 200,
    );
    assert(f.sent.length === 1);
    assert(
      !f.calls.some(
        (c) =>
          c.a === "schedule_notifications" ||
          c.a === "ten_day_email_work" ||
          c.a === "claim_notifications",
      ),
    );
  },
);
Deno.test("unauthenticated tick cannot claim", async () => {
  const f = fixture("unauthorized");
  assert(
    (
      await thanksHandler(f.deps)(
        new Request("https://example.test", { method: "POST" }),
        { checkin_thanks_tick: true },
      )
    ).status === 401,
  );
  assert(!f.calls.length);
});
