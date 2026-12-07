// Disposable databases only; no provider HTTP and no production credentials.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { TestPostgres } from "../tests/support/postgres";
import { ticketFixture } from "../tests/support/ticket-fixture";
const q = (v: unknown) => `'${String(v).replaceAll("'", "''")}'`;
export function thanksRpc(
  db: TestPostgres,
  user: string,
  fn: string,
  event: string,
  action = "READ",
  payload: object = {},
) {
  return JSON.parse(
    db
      .sql(
        `begin;set local role authenticated;set local request.jwt.claim.sub=${q(user)};select ${fn}(${q(event)},${q(action)},${q(JSON.stringify(payload))}::jsonb);commit;`,
      )
      .trim(),
  );
}
async function main() {
  const db = new TestPostgres();
  try {
    await db.start("pre-checkin-thanks");
    const f = ticketFixture(db);
    const check = (
      uid: string,
      gid: string,
      payload: object = { guest_id: gid, method: "MANUAL" },
    ) =>
      db.rpc(uid, "app_mutate", {
        p_event: f.event,
        p_mutation: randomUUID(),
        p_type: "CHECKIN_CREATE",
        p_payload: payload,
      });
    const remove = (id: string) =>
      db.rpc(f.staff, "app_mutate", {
        p_event: f.event,
        p_mutation: randomUUID(),
        p_type: "CHECKIN_REVERT",
        p_payload: { id },
      });
    const early = check(f.admin, f.individual.id);
    const hashes = () =>
      db.sql(
        "select md5(jsonb_agg(to_jsonb(g) order by id)::text) from guests g; select md5(jsonb_agg(to_jsonb(r) order by id)::text) from rsvps r;",
      );
    const previous = hashes();
    const pol = db.sql(
      "select md5(jsonb_agg(to_jsonb(p) order by tablename,policyname)::text) from pg_policies p where schemaname='public';",
    );
    const sql = readFileSync(
      "supabase/migrations/20261207192400_checkin_thank_you_email.sql",
      "utf8",
    );
    db.sql(sql.replace(/commit;\s*$/, "rollback;"));
    assert.equal(
      db
        .sql(
          "select to_regclass('notification_private.thanks_context') is null;",
        )
        .trim(),
      "t",
    );
    db.sql(sql);
    assert.equal(hashes(), previous);
    assert.equal(
      db.sql(
        "select md5(jsonb_agg(to_jsonb(p) order by tablename,policyname)::text) from pg_policies p where schemaname='public';",
      ),
      pol,
    );
    const admin = (a = "READ", p: object = {}) =>
      thanksRpc(db, f.admin, "checkin_thanks_admin", f.event, a, p);
    const work = (a: string, j?: any, p: object = {}) =>
      JSON.parse(
        db
          .sql(
            `begin;set local role service_role;select checkin_thanks_work(${q(a)},${j ? q(j.event_id) : "null"}::uuid,${j ? q(j.id) : "null"}::uuid,${j?.attempts ?? "null"},${j ? q(j.locked_at) : "null"}::timestamptz,${q(JSON.stringify(p))}::jsonb);commit;`,
          )
          .trim(),
      );
    const save = (enabled: boolean) => {
      const c = admin();
      return admin("SAVE", {
        version: c.version,
        enabled,
        subject: c.subject,
        body: c.body,
        image_url: "",
      });
    };
    assert.equal(admin().enabled, false);
    assert.equal(admin().results.length, 0);
    save(true);
    assert.equal(admin().results.length, 0, "no historical backfill");
    db.sql(
      `insert into guest_contacts(event_id,guest_id,email) values('${f.event}','${f.a.id}','same@example.test'),('${f.event}','${f.b.id}','same@example.test') on conflict(guest_id) do update set email=excluded.email;`,
    );
    for (const uid of [f.staff, f.owner, f.stranger])
      assert.throws(() => thanksRpc(db, uid, "checkin_thanks_admin", f.event));
    for (const role of ["anon", "authenticated"]) {
      assert.equal(
        db
          .sql(
            `select has_function_privilege('${role}','checkin_thanks_work(text,uuid,uuid,integer,timestamptz,jsonb)','execute');`,
          )
          .trim(),
        "f",
      );
      assert.equal(
        db
          .sql(
            `select has_table_privilege('${role}','notification_private.thanks_context','select');`,
          )
          .trim(),
        "f",
      );
    }
    const a = check(f.admin, f.a.id),
      b = check(f.staff, f.b.id);
    assert.equal(admin().results.length, 2);
    assert(b.id);
    assert.deepEqual(
      admin().results.map((r: any) => r.email),
      ["same@example.test", "same@example.test"],
    );
    check(f.staff, f.a.id);
    assert.equal(admin().results.length, 2, "duplicate check-in no extra job");
    assert.equal(
      db
        .sql(
          "select count(*) from claim_notifications(50) where checkin_thanks;",
        )
        .trim(),
      "0",
      "old worker cannot claim transactional jobs",
    );
    let jobs = work("CLAIM");
    assert.equal(jobs.length, 2);
    assert.equal(work("CLAIM").length, 0, "leases exclusive");
    let j = jobs.find((j: any) => j.guest_id === f.a.id),
      other = jobs.find((j: any) => j.guest_id === f.b.id);
    remove(a.id);
    assert.equal(work("PEEK", j).ready, false, "cancel before admission");
    check(f.staff, f.a.id);
    jobs = work("CLAIM");
    j = jobs.find((x: any) => x.guest_id === f.a.id);
    assert(j);
    assert.equal(work("PEEK", j).name, f.a.name);
    const admission = work("START", j, { hash: "a".repeat(64) }).admission;
    assert(admission);
    assert.equal(
      work("START", j, { hash: "a".repeat(64) }).ready,
      false,
      "consume once",
    );
    remove(
      db.sql(`select id from checkins where guest_id='${f.a.id}';`).trim(),
    );
    assert(
      work("FINISH", j, {
        status: "sent",
        admission,
        provider_id: "controlled-provider-id",
      }).ready,
      "accepted send cannot be undone",
    );
    check(f.admin, f.a.id);
    assert.equal(work("CLAIM").length, 0, "no resend after success");
    assert(work("PEEK", other).ready);
    let adm = work("START", other, { hash: "b".repeat(64) }).admission;
    work("FINISH", other, {
      status: "uncertain",
      admission: adm,
      reason: "controlled timeout",
    });
    assert.equal(work("CLAIM").length, 0, "uncertain never reclaimed");
    remove(early.id);
    const noEmail = check(f.admin, f.individual.id);
    assert(
      admin().results.some((r: any) => r.reason === "E-mail não cadastrado"),
    );
    assert(noEmail.id);
    save(false);
    const before = admin().results.length;
    const fresh = f.action("GUEST_CREATE", { name: "Sem disparo" });
    db.sql(`update rsvps set status='CONFIRMED' where guest_id='${fresh.id}';`);
    check(f.staff, fresh.id);
    assert.equal(admin().results.length, before, "disabled no job");
    save(true);
    assert.equal(
      admin().results.length,
      before,
      "activation no retroactive jobs",
    );
    // RSVP, reads and QR issuance do not enqueue anything.
    db.rpc(f.owner, "app_snapshot", { p_event: f.event });
    db.rpc(f.owner, "issue_ticket", {
      p_event: f.event,
      p_guest: f.a.id,
      p_regenerate: false,
    });
    assert.equal(admin().results.length, before);
    // Concurrency on a new confirmed guest, mixing both operator roles.
    const concurrent = f.action("GUEST_CREATE", { name: "Concorrente" });
    db.sql(
      `update rsvps set status='CONFIRMED' where guest_id='${concurrent.id}';insert into guest_contacts(event_id,guest_id,email) values('${f.event}','${concurrent.id}','concurrent@example.test') on conflict(guest_id) do update set email=excluded.email;`,
    );
    const parallel = (uid: string) =>
      new Promise<void>((resolve, reject) => {
        const source = `begin;set local role authenticated;set local request.jwt.claim.sub='${uid}';select app_mutate('${f.event}','${randomUUID()}','CHECKIN_CREATE','{"guest_id":"${concurrent.id}","method":"MANUAL"}'::jsonb);select pg_sleep(.1);commit;`;
        const args = db.ci
          ? [
              "-u",
              "postgres",
              "psql",
              "-d",
              db.name,
              "-qAt",
              "-v",
              "ON_ERROR_STOP=1",
            ]
          : [
              "exec",
              "-i",
              db.name,
              "psql",
              "-U",
              "postgres",
              "-qAt",
              "-v",
              "ON_ERROR_STOP=1",
            ];
        const child = spawn(db.ci ? "sudo" : "docker", args);
        let err = "";
        child.stderr.on("data", (b) => (err += b));
        child.on("exit", (n) => (n === 0 ? resolve() : reject(Error(err))));
        child.stdin.end(source);
      });
    await Promise.all([parallel(f.admin), parallel(f.staff)]);
    assert.equal(
      db
        .sql(
          `select count(*) from notification_private.thanks_context where guest_id='${concurrent.id}';`,
        )
        .trim(),
      "1",
    );
    const token = "controlled-QR-token",
      hash = createHash("sha256").update(token).digest("hex");
    const qr = f.action("GUEST_CREATE", { name: "QR" });
    db.sql(
      `update rsvps set status='CONFIRMED' where guest_id='${qr.id}';insert into qr_credentials(event_id,guest_id,token_hash) values('${f.event}','${qr.id}','${hash}');`,
    );
    check(f.staff, qr.id, { method: "QR", token_hash: hash });
    assert(admin().results.some((r: any) => r.guest_id === qr.id));
    assert.equal(
      db
        .sql(
          "select count(*) from notification_private.thanks_settings where enabled;",
        )
        .trim(),
      "1",
    );
    assert(
      db
        .sql("select count(*) from audit_logs where entity='checkin_thanks';")
        .trim() !== "0",
    );
    assert.equal(
      db
        .sql(
          "select count(*) from notification_private.thanks_context c join notification_jobs j on j.id=c.job_id where j.message_id is not null or j.rule_id is not null or j.channel<>'EMAIL';",
        )
        .trim(),
      "0",
      "no modal/push/publication",
    );
    // Safe retry, stale leases and invalid addresses, all in the disposable database.
    const createFresh = (name: string, email: string) => {
      const g = f.action("GUEST_CREATE", { name });
      db.sql(
        `update rsvps set status='CONFIRMED' where guest_id='${g.id}';update guest_contacts set email=${q(email)} where guest_id='${g.id}';`,
      );
      return g;
    };
    const invalid = createFresh("Endereço inválido", "invalid");
    check(f.admin, invalid.id);
    assert(
      admin().results.some(
        (r: any) => r.guest_id === invalid.id && r.reason === "E-mail inválido",
      ),
    );
    const retry = createFresh("Retomada segura", "retry@example.test");
    check(f.admin, retry.id);
    let retryJob = work("CLAIM").find((x: any) => x.guest_id === retry.id);
    assert(retryJob);
    work("FINISH", retryJob, {
      status: "retry",
      admission: null,
      reason: "provider not configured",
    });
    db.sql(
      `update notification_jobs set next_attempt_at=now() where id='${retryJob.id}';`,
    );
    retryJob = work("CLAIM").find((x: any) => x.guest_id === retry.id);
    assert.equal(retryJob.attempts, 2);
    db.sql(
      `update notification_jobs set locked_at=now()-interval '3 minutes' where id='${retryJob.id}';`,
    );
    const recovered = work("CLAIM").find((x: any) => x.guest_id === retry.id);
    assert.equal(recovered.attempts, 3);
    assert.equal(
      work("START", retryJob, { hash: "c".repeat(64) }).ready,
      false,
      "old lease cannot send",
    );
    work("START", recovered, { hash: "c".repeat(64) });
    db.sql(
      `update notification_jobs set locked_at=now()-interval '3 minutes' where id='${retryJob.id}';`,
    );
    assert(!work("CLAIM").some((x: any) => x.guest_id === retry.id));
    assert.equal(
      db
        .sql(`select status from notification_jobs where id='${retryJob.id}';`)
        .trim(),
      "uncertain",
    );
    // Queue persistence failure must not undo arrival; visible sanitized incident, no hidden email.
    const fault = createFresh("Falha controlada", "fault@example.test");
    db.sql(
      "alter table notification_jobs add constraint controlled_queue_failure check(not checkin_thanks) not valid;",
    );
    assert(check(f.staff, fault.id).id);
    db.sql(
      "alter table notification_jobs drop constraint controlled_queue_failure;",
    );
    assert.equal(admin().queue_errors, 1);
    assert(
      !JSON.stringify(
        db.rpc(f.staff, "app_snapshot", { p_event: f.event }),
      ).includes("same@example.test"),
    );
    assert.throws(() =>
      thanksRpc(db, f.admin, "checkin_thanks_admin", randomUUID()),
    );
    console.log(
      "PASS: upgrade/rollback, preservation/RLS, operators/manual/QR, per-person email, no retroactive RSVP, idempotence, concurrency, reversal, admission and audit",
    );
  } finally {
    db.stop();
  }
}
if (process.argv[1]?.endsWith("test-checkin-thanks.ts"))
  main().catch((e) => {
    console.error(e.stack || e.message);
    process.exit(1);
  });
