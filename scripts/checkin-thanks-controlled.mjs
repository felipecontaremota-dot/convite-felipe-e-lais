// Run explicitly with Deno. Default is fully simulated; NEVER connects to Supabase.
import { TestPostgres } from "../tests/support/postgres.ts";
import { ticketFixture } from "../tests/support/ticket-fixture.ts";
import {
  deliverThanks,
  thanksDependencies,
} from "../supabase/functions/dispatch-notifications/checkin-thanks.ts";
import { provider } from "../supabase/functions/_shared/providers.ts";
import { randomUUID } from "node:crypto";
import process from "node:process";
const live = process.argv.includes("--send");
const email =
  process.argv.find((v) => v.startsWith("--email="))?.slice(8) ||
  "controlled@example.test";
if (
  live &&
  (process.env.ALLOW_CONTROLLED_THANKS !== "yes" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.endsWith(".test") ||
    !thanksDependencies.configured())
)
  throw Error(
    "Live test denied: explicitly set ALLOW_CONTROLLED_THANKS=yes, --send, --email=CONTROLLED_ADDRESS and existing private Resend configuration.",
  );
const db = new TestPostgres(),
  q = (v) => `'${String(v).replaceAll("'", "''")}'`;
try {
  await db.start();
  const f = ticketFixture(db);
  const admin = (action, payload = {}) =>
    JSON.parse(
      db
        .sql(
          `begin;set local role authenticated;set local request.jwt.claim.sub='${f.admin}';select checkin_thanks_admin('${f.event}',${q(action)},${q(JSON.stringify(payload))}::jsonb);commit;`,
        )
        .trim(),
    );
  const cfg = admin("READ");
  admin("SAVE", {
    version: cfg.version,
    enabled: true,
    subject: cfg.subject,
    body: cfg.body,
    image_url: "",
  });
  db.sql(
    `update guest_contacts set email=${q(email)} where guest_id='${f.a.id}';`,
  );
  const check = () =>
    db.rpc(f.admin, "app_mutate", {
      p_event: f.event,
      p_mutation: randomUUID(),
      p_type: "CHECKIN_CREATE",
      p_payload: { guest_id: f.a.id, method: "MANUAL" },
    });
  check();
  const work = (action, job = null, payload = {}) =>
    JSON.parse(
      db
        .sql(
          `begin;set local role service_role;select checkin_thanks_work(${q(action)},${job ? q(job.event_id) : "null"}::uuid,${job ? q(job.id) : "null"}::uuid,${job?.attempts ?? "null"},${job ? q(job.locked_at) : "null"}::timestamptz,${q(JSON.stringify(payload))}::jsonb);commit;`,
        )
        .trim(),
    );
  const jobs = work("CLAIM");
  if (jobs.length !== 1) throw Error("Expected one local job");
  const adapter = {
    rpc: async (fn, args) => {
      if (fn !== "checkin_thanks_work") throw Error("Unexpected RPC");
      return {
        data: work(
          args.p_action,
          args.p_job
            ? {
                id: args.p_job,
                event_id: args.p_event,
                attempts: args.p_attempt,
                locked_at: args.p_lease,
              }
            : null,
          args.p_payload,
        ),
        error: null,
      };
    },
  };
  const deps = {
    ...thanksDependencies,
    configured: () => true,
    provider: live
      ? provider
      : () => ({
          send: async () => ({
            status: "sent",
            provider: "resend",
            providerId: "MOCK-NO-EMAIL",
          }),
        }),
  };
  const result = await deliverThanks(adapter, jobs[0], deps);
  if (result !== "sent")
    throw Error(
      `Controlled result: ${result}. Do not automatically repeat an indeterminate live test; inspect Resend first.`,
    );
  check();
  if (work("CLAIM").length !== 0) throw Error("Duplicate job");
  const row = admin("READ").results[0];
  console.log(
    JSON.stringify({
      mode: live ? "EXPLICIT_CONTROLLED_RESEND" : "MOCK_NO_EMAIL",
      checkin: "local disposable only",
      status: row.status,
      provider_id: row.provider_id,
      duplicate_prevented: true,
      cleanup: "exclusive database is removed in finally",
    }),
  );
} finally {
  db.stop();
}
