// Destructive regressions run only in a disposable local PostgreSQL. No HTTP/provider.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { guestExportRows } from "../src/features/guests/guestExport";
import { randomUUID, createHash } from "node:crypto";
import { TestPostgres } from "../tests/support/postgres";
import { ticketFixture } from "../tests/support/ticket-fixture";
const migration =
  "supabase/migrations/20261208171332_guest_deletion_communication_history.sql";
const q = (v: unknown) => `'${String(v).replaceAll("'", "''")}'`;
async function main() {
  const db = new TestPostgres();
  try {
    await db.start("pre-checkin-thanks");
    const f = ticketFixture(db);
    db.sql(
      readFileSync(
        "supabase/migrations/20261207192400_checkin_thank_you_email.sql",
        "utf8",
      ),
    );
    db.sql("update notification_private.thanks_settings set enabled=true;");
    const scalar = (sql: string) => db.sql(sql).trim();
    const snap = (uid = f.admin) =>
      db.rpc(uid, "app_snapshot", { p_event: f.event });
    const make = (name: string) => {
      const g = f.action("GUEST_CREATE", {
        name,
        email: "controlled@example.test",
      });
      db.sql(`update rsvps set status='CONFIRMED' where guest_id=${q(g.id)};`);
      return g;
    };
    const check = (id: string) =>
      db.rpc(f.staff, "app_mutate", {
        p_event: f.event,
        p_type: "CHECKIN_CREATE",
        p_mutation: randomUUID(),
        p_payload: { guest_id: id, method: "MANUAL" },
      });
    const remove = (id: string, uid = f.admin) => {
      const s = snap();
      const g = s.guests.find((g: any) => g.id === id),
        i = s.invitations.find((i: any) => i.id === g.invitation_id);
      return db.rpc(uid, "admin_action", {
        p_event: f.event,
        p_action: "GUEST_DELETE",
        p_payload: {
          guests: [{ id, version: g.version, invitation_version: i.version }],
        },
      });
    };
    const work = (action: string, j?: any, payload: object = {}) =>
      JSON.parse(
        scalar(
          `begin;set local role service_role;select checkin_thanks_work(${q(action)},${j ? q(j.event_id) : "null"}::uuid,${j ? q(j.id) : "null"}::uuid,${j?.attempts ?? "null"},${j ? q(j.locked_at) : "null"}::timestamptz,${q(JSON.stringify(payload))}::jsonb);commit;`,
        ),
      );
    const before = make("Before migration");
    check(before.id);
    assert.throws(
      () => remove(before.id),
      /thanks_context_event_id_guest_id_fkey/,
      "reproduce exact production FK failure",
    );
    const policy = scalar(
      "select md5(jsonb_agg(to_jsonb(p) order by schemaname,tablename,policyname)::text) from pg_policies p;",
    );
    const functions = scalar(
      "select md5(string_agg(pg_get_functiondef(oid),'' order by oid)) from pg_proc where oid in ('public.admin_action(uuid,text,jsonb)'::regprocedure,'public.app_snapshot(uuid)'::regprocedure,'public.app_mutate(uuid,uuid,text,jsonb)'::regprocedure,'public.checkin_thanks_work(text,uuid,uuid,integer,timestamptz,jsonb)'::regprocedure);",
    );
    const original = scalar(
      "select md5(jsonb_agg(to_jsonb(g) order by id)::text) from guests g;",
    );
    const sql = readFileSync(migration, "utf8");
    db.sql(sql.replace(/commit;\s*$/, "rollback;"));
    assert.equal(
      scalar(
        "select to_regclass('notification_private.guest_history') is null;",
      ),
      "t",
    );
    assert.equal(
      scalar(
        "select md5(jsonb_agg(to_jsonb(g) order by id)::text) from guests g;",
      ),
      original,
    );
    db.sql(sql);
    assert.equal(
      scalar(
        "select md5(string_agg(pg_get_functiondef(oid),'' order by oid)) from pg_proc where oid in ('public.admin_action(uuid,text,jsonb)'::regprocedure,'public.app_snapshot(uuid)'::regprocedure,'public.app_mutate(uuid,uuid,text,jsonb)'::regprocedure,'public.checkin_thanks_work(text,uuid,uuid,integer,timestamptz,jsonb)'::regprocedure);",
      ),
      functions,
    );
    assert.equal(
      scalar(
        "select md5(jsonb_agg(to_jsonb(p) order by schemaname,tablename,policyname)::text) from pg_policies p where not(schemaname='notification_private' and tablename='guest_history');",
      ),
      policy,
    );
    remove(before.id);
    assert.equal(
      scalar(
        `select status from notification_jobs where guest_id=${q(before.id)};`,
      ),
      "skipped",
    );
    assert.equal(
      scalar(`select count(*) from checkins where guest_id=${q(before.id)};`),
      "0",
    );
    assert(!snap().guests.some((g: any) => g.id === before.id));
    assert(!snap(f.staff).guests.some((g: any) => g.id === before.id));
    assert.equal(
      scalar(
        `select count(*) from audit_logs where entity='checkins' and metadata->'checkin'->>'guest_id'=${q(before.id)};`,
      ),
      "2",
    );
    const fresh = make("Fresh"),
      sent = make("Sent"),
      admitted = make("Admitted"),
      reversed = make("Reversed");
    remove(fresh.id);
    const ticket = db.rpc(f.stranger, "issue_ticket", {
      p_event: f.event,
      p_guest: f.individual.id,
      p_regenerate: false,
    });
    check(sent.id);
    check(admitted.id);
    const reverse = check(reversed.id);
    db.rpc(f.staff, "app_mutate", {
      p_event: f.event,
      p_type: "CHECKIN_REVERT",
      p_mutation: randomUUID(),
      p_payload: { id: reverse.id },
    });
    const jobs = work("CLAIM"),
      s = jobs.find((j: any) => j.guest_id === sent.id),
      a = jobs.find((j: any) => j.guest_id === admitted.id);
    const start = work("START", s, { hash: "a".repeat(64) });
    assert(start.ready);
    assert(
      work("FINISH", s, {
        admission: start.admission,
        status: "sent",
        provider_id: "resend-controlled-history",
      }).ready,
    );
    const admission = work("START", a, { hash: "b".repeat(64) });
    assert(admission.ready);
    const history = scalar(
      `select to_jsonb(c)::text from notification_private.thanks_context c where guest_id=${q(sent.id)};`,
    );
    remove(sent.id);
    remove(admitted.id);
    remove(reversed.id);
    assert.equal(
      scalar(
        `select to_jsonb(c)::text from notification_private.thanks_context c where guest_id=${q(sent.id)};`,
      ),
      history,
    );
    assert.equal(
      scalar(
        `select provider_id from delivery_attempts where job_id=${q(s.id)};`,
      ),
      "resend-controlled-history",
    );
    assert(
      work("FINISH", a, {
        admission: admission.admission,
        status: "sent",
        provider_id: "resend-after-deletion",
      }).ready,
      "admitted delivery finalization preserves provider ID after deletion",
    );
    assert.equal(
      scalar(
        `select provider_id from delivery_attempts where job_id=${q(a.id)};`,
      ),
      "resend-after-deletion",
    );
    assert.equal(work("CLAIM").length, 0, "no resend after deletion");
    assert.throws(
      () =>
        db.sql(
          `insert into notification_jobs(event_id,guest_id,channel,idempotency_key) values(${q(f.event)},${q(sent.id)},'EMAIL',${q(randomUUID())});`,
        ),
      /active communication guest required/,
    );
    assert.throws(
      () =>
        db.sql(
          `insert into guests(id,event_id,invitation_id,name) values(${q(sent.id)},${q(f.event)},${q(sent.invitation_id)},'Recycled');`,
        ),
      /guest identity already archived/,
    );
    // Preserve messages and their general-channel delivery evidence, not just thanks.
    const message = db.rpc(f.owner, "app_mutate", {
      p_event: f.event,
      p_type: "MESSAGE_SEND",
      p_mutation: randomUUID(),
      p_payload: {
        content: "Historical private message",
        sender_guest_id: f.a.id,
      },
    });
    void message;
    const mid = scalar(
      `select id from messages where sender_guest_id=${q(f.a.id)} order by created_at desc limit 1;`,
    );
    db.sql(
      `insert into notification_jobs(event_id,guest_id,message_id,channel,idempotency_key,status) values(${q(f.event)},${q(f.a.id)},${q(mid)},'EMAIL',${q(randomUUID())},'sent');`,
    );
    const other = scalar(
      `select to_jsonb(g)::text from guests g where id=${q(f.b.id)};`,
    );
    assert.throws(() => remove(f.a.id, f.staff), /unauthorized/);
    assert.throws(() => remove(f.a.id, f.owner), /unauthorized/);
    remove(f.a.id);
    assert.equal(
      scalar(`select to_jsonb(g)::text from guests g where id=${q(f.b.id)};`),
      other,
    );
    assert.equal(
      scalar(
        `select count(*) from messages where id=${q(mid)} and sender_guest_id=${q(f.a.id)};`,
      ),
      "1",
    );
    assert.equal(
      scalar(
        `select count(*) from notification_jobs where guest_id=${q(f.a.id)} and status='sent';`,
      ),
      "1",
    );
    assert.equal(
      scalar(
        `select count(*) from guests where invitation_id=${q(f.family.id)};`,
      ),
      "1",
    );
    assert.equal(
      scalar(
        `select count(*) from invitation_sessions where invitation_id=${q(f.family.id)};`,
      ),
      "0",
    );
    assert.throws(
      () =>
        db.rpc(f.owner, "issue_ticket", {
          p_event: f.event,
          p_guest: f.a.id,
          p_regenerate: false,
        }),
      /unauthorized|invalid|not found|not confirmed/i,
    );
    remove(f.individual.id);
    assert.equal(
      scalar(
        `select count(*) from qr_credentials where guest_id=${q(f.individual.id)};`,
      ),
      "0",
    );
    assert.throws(
      () =>
        db.rpc(f.staff, "app_mutate", {
          p_event: f.event,
          p_type: "CHECKIN_CREATE",
          p_mutation: randomUUID(),
          p_payload: {
            method: "QR",
            token_hash: createHash("sha256").update(ticket.token).digest("hex"),
            guest_id: f.individual.id,
          },
        }),
      /invalid|not found|not confirmed/i,
    );
    assert.equal(
      scalar(
        "select count(*) from notification_private.guest_history where deleted_at is not null;",
      ),
      "7",
    );
    assert.equal(
      snap(f.owner).role,
      null,
      "deleted family member's old session is revoked",
    );
    const batchA = make("Batch A"),
      batchB = make("Batch B");
    check(batchA.id);
    check(batchB.id);
    const bstate = snap();
    const batchPayload = [batchA, batchB].map((g) => ({
      id: g.id,
      version: bstate.guests.find((x: any) => x.id === g.id).version,
      invitation_version: bstate.invitations.find(
        (x: any) => x.id === g.invitation_id,
      ).version,
    }));
    assert.throws(
      () =>
        f.action("GUEST_DELETE_BATCH", {
          guests: [batchPayload[0], { ...batchPayload[1], version: 99999 }],
        }),
      /conflict/,
    );
    assert.equal(
      scalar(
        `select count(*) from guests where id in (${q(batchA.id)},${q(batchB.id)});`,
      ),
      "2",
      "stale batch rolls back every guest",
    );
    f.action("GUEST_DELETE_BATCH", { guests: batchPayload });
    const remaining = snap();
    assert.equal(remaining.guests.length, 1);
    assert.equal(remaining.checkins.length, 0);
    assert.equal(remaining.rsvps.length, 1);
    assert.equal(
      guestExportRows(remaining, "", "ALL").length,
      1,
      "Excel/PDF share the active guest export source",
    );
    const hold = (source: string) => {
      let mark!: () => void;
      const ready = new Promise<void>((r) => {
        mark = r;
      });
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
            "-h",
            "127.0.0.1",
            "-U",
            "postgres",
            "-qAt",
            "-v",
            "ON_ERROR_STOP=1",
          ];
      const child = spawn(db.ci ? "sudo" : "docker", args);
      let errors = "";
      child.stdout.on("data", (b) => {
        if (String(b).includes("HELD")) mark();
      });
      child.stderr.on("data", (b) => {
        errors += b;
      });
      const done = new Promise<void>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (n) => {
          if (n === 0) resolve();
          else reject(Error(errors));
        });
      });
      child.stdin.end(source);
      return {
        ready: Promise.race([
          ready,
          done.then(() => {
            throw Error("Missing lock marker");
          }),
        ]),
        done,
      };
    };
    const deletionSql = (id: string) => {
      const state = snap(),
        g = state.guests.find((x: any) => x.id === id),
        i = state.invitations.find((x: any) => x.id === g.invitation_id);
      return `begin;set local role authenticated;set local request.jwt.claim.sub=${q(f.admin)};select admin_action(${q(f.event)},'GUEST_DELETE',${q(JSON.stringify({ guests: [{ id, version: g.version, invitation_version: i.version }] }))}::jsonb);select 'HELD';select pg_sleep(.5);commit;`;
    };
    const losing = make("Deletion wins admission");
    check(losing.id);
    const losingJob = work("CLAIM").find((x: any) => x.guest_id === losing.id);
    const deletion = hold(deletionSql(losing.id));
    await deletion.ready;
    assert.equal(
      work("START", losingJob, { hash: "c".repeat(64) }).ready,
      false,
    );
    await deletion.done;
    const winning = make("Admission wins deletion");
    check(winning.id);
    const winningJob = work("CLAIM").find(
      (x: any) => x.guest_id === winning.id,
    );
    const admissionRace = hold(
      `begin;set local role service_role;select checkin_thanks_work('START',${q(f.event)},${q(winningJob.id)},${winningJob.attempts},${q(winningJob.locked_at)}::timestamptz,'{"hash":"${"d".repeat(64)}"}'::jsonb);select 'HELD';select pg_sleep(.5);commit;`,
    );
    await admissionRace.ready;
    remove(winning.id);
    await admissionRace.done;
    const admittedAt = scalar(
      `select delivery_started_at from notification_jobs where id=${q(winningJob.id)};`,
    );
    assert(
      work("FINISH", winningJob, {
        admission: admittedAt,
        status: "sent",
        provider_id: "concurrent-provider-result",
      }).ready,
    );
    assert.equal(work("CLAIM").length, 0);
    check(f.b.id);
    check(f.b.id);
    assert.equal(
      scalar(
        `select count(*) from notification_private.thanks_context where guest_id=${q(f.b.id)};`,
      ),
      "1",
      "other guests keep one context despite repeated check-in",
    );
    assert.throws(
      () =>
        db.sql(
          "begin;set local role authenticated;select * from notification_private.guest_history;rollback;",
        ),
      /permission denied/,
    );
    assert.throws(
      () =>
        db.sql(
          "begin;set local role anon;select notification_private.detach_guest_communications();rollback;",
        ),
      /permission denied/,
    );
    console.log(
      "PASS: production FK reproduction; upgrade/rollback; unchanged RPCs/RLS; fresh/family/confirmed/active/reversed/sent/pending deletion; historical jobs/messages/provider IDs; counters/snapshots/QR; authorization; no resend; admitted completion after deletion.",
    );
  } finally {
    db.stop();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
