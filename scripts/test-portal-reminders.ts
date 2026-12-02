// Every write below targets a disposable PostgreSQL database, never production.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { TestPostgres } from "../tests/support/postgres";
import { ticketFixture } from "../tests/support/ticket-fixture";
const db = new TestPostgres();
const quote = (s: unknown) => `'${String(s).replaceAll("'", "''")}'`;
async function main() {
  try {
    await db.start("pre-portal-reminders");
    const f = ticketFixture(db);
    db.sql(
      `update events set starts_at=clock_timestamp()+interval '31 days' where id='${f.event}';`,
    );
    const publish = (title: string, channels = ["IN_APP"]) => {
      const id = randomUUID();
      f.action("NOTIFICATION_PUBLISH", {
        id,
        title,
        body: `${title}\n\nMensagem preservada **em destaque** 💙`,
        channels,
        audience: "GENERAL",
      });
      return id;
    };
    const old = publish("Histórico mais antigo", ["EMAIL", "PUSH"]),
      recent = publish("Histórico recente");
    db.sql(
      `update messages set published_at=clock_timestamp()-interval '2 days' where id='${old}';update messages set published_at=clock_timestamp()-interval '1 day' where id='${recent}';`,
    );
    const digest = () =>
      db.sql(`select jsonb_build_object(
 'guests',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from guests t),
 'invitations',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from invitations t),
 'rsvps',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from rsvps t),
 'messages',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from messages t),
 'recipients',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from message_recipients t),
 'jobs',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from notification_jobs t),
 'rules',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from notification_rules t),
 'events',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from events t),
 'audit',(select md5(jsonb_agg(to_jsonb(t) order by id)::text) from audit_logs t),
 'campaign',(select md5(jsonb_agg(to_jsonb(t))::text) from notification_private.ten_day_campaigns t),
 'policies',(select md5(jsonb_agg(to_jsonb(t) order by schemaname,tablename,policyname)::text) from pg_policies t),
 'functions',(select md5(jsonb_agg(jsonb_build_object('oid',p.oid,'body',pg_get_functiondef(p.oid),'acl',p.proacl) order by p.oid)::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname not in ('portal_reminders','portal_reminder_settings')));`);
    const before = digest();
    const path = readdirSync("supabase/migrations").find((p) =>
      p.endsWith("_portal_reminder_modals.sql"),
    )!;
    const sql = readFileSync("supabase/migrations/" + path, "utf8");
    db.sql(sql.replace(/commit;\s*$/, "rollback;"));
    assert.equal(
      db
        .sql(
          "select to_regclass('notification_private.modal_receipts') is null",
        )
        .trim(),
      "t",
    );
    assert.equal(digest(), before);
    db.sql(sql);
    assert.equal(
      digest(),
      before,
      "migration must preserve all old rows, policies, functions and channel/campaign settings",
    );
    const call = (
      uid = f.owner,
      guest = f.a.id,
      action = "PENDING",
      message?: string,
      event = f.event,
    ) =>
      db.rpc(uid, "portal_reminders", {
        p_event: event,
        p_guest: guest,
        p_action: action,
        p_message: message,
      });
    const pending = () => call().items.map((x: any) => x.id);
    const settings = (
      kind?: string,
      id?: string,
      version?: number,
      enabled?: boolean,
      uid = f.admin,
      event = f.event,
    ) =>
      db.rpc(uid, "portal_reminder_settings", {
        p_event: event,
        p_kind: kind,
        p_source: id,
        p_version: version,
        p_enabled: enabled,
      });
    assert.deepEqual(pending(), [old, recent]);
    assert.equal(call().total, 2);
    assert.equal(
      db.sql("select count(*) from notification_private.modal_receipts").trim(),
      "0",
      "fetch must not record presentation",
    );
    for (const uid of [f.admin, f.staff, randomUUID()])
      assert.throws(() => call(uid), /unauthorized/);
    assert.throws(() => call(f.owner, f.b.id), /unauthorized/);
    for (const uid of [f.owner, f.staff])
      assert.throws(
        () => settings(undefined, undefined, undefined, undefined, uid),
        /unauthorized/,
      );
    assert.throws(() =>
      db.sql(`set role anon;select portal_reminders('${f.event}');`),
    );
    for (const table of [
      "modal_receipts",
      "modal_settings",
      "modal_publications",
    ])
      assert.throws(() =>
        db.sql(
          `set role authenticated;select * from notification_private.${table};`,
        ),
      );
    assert.throws(
      () =>
        db.rpc(f.owner, "record_guest_activity", {
          p_event: f.event,
          p_kind: "REMINDER_PRESENTED",
          p_request: randomUUID(),
        }),
      /invalid activity/,
    );
    assert.equal(call(f.owner, f.a.id, "PRESENT", old).duplicate, false);
    assert.equal(call(f.secondDevice, f.a.id, "PRESENT", old).duplicate, true);
    assert(
      pending().includes(old),
      "presentation without dismissal stays pending after reload",
    );
    assert.equal(call(f.owner, f.a.id, "DISMISS", old).duplicate, false);
    assert.equal(call(f.secondDevice, f.a.id, "DISMISS", old).duplicate, true);
    assert(
      !call(f.secondDevice).items.some((x: any) => x.id === old),
      "same guest on another device must not receive closed reminder",
    );
    db.sql(
      `update invitation_sessions set profile_guest_id='${f.b.id}' where user_id='${f.secondDevice}';`,
    );
    assert(
      call(f.secondDevice, f.b.id).items.some((x: any) => x.id === old),
      "family member owns a separate receipt",
    );
    assert.throws(
      () => call(f.secondDevice, f.a.id, "DISMISS", recent),
      /unauthorized/,
    );
    const history = db.rpc(f.admin, "guest_activity_history", {
      p_event: f.event,
    });
    assert.equal(
      history.items.filter((a: any) => a.kind === "REMINDER_PRESENTED").length,
      1,
    );
    assert.equal(
      history.items.filter((a: any) => a.kind === "REMINDER_DISMISSED").length,
      1,
    );
    assert.equal(
      history.items.find((a: any) => a.kind === "REMINDER_PRESENTED")
        .reminder_title,
      "Histórico mais antigo",
    );
    assert.equal(
      db.sql("select count(*) from message_reads").trim(),
      "0",
      "dismissal must never claim complete reading or mark family feed read",
    );
    const future = publish("Ainda não disponibilizado");
    db.sql(
      `update messages set published_at=clock_timestamp()+interval '1 hour' where id='${future}';`,
    );
    assert(!pending().includes(future));
    assert.throws(
      () => call(f.owner, f.a.id, "PRESENT", future),
      /unavailable/,
    );
    assert.throws(
      () => call(f.owner, f.a.id, "DISMISS", future),
      /unavailable/,
    );
    const selected = publish("Selecionados históricos");
    db.sql(
      `delete from message_recipients where message_id='${selected}' and guest_id<>'${f.a.id}';`,
    );
    assert(pending().includes(selected));
    assert(
      !call(f.stranger, f.individual.id).items.some(
        (m: any) => m.id === selected,
      ),
    );
    assert.throws(
      () => call(f.stranger, f.individual.id, "PRESENT", selected),
      /unavailable/,
    );
    db.sql(`update rsvps set status='DECLINED' where guest_id='${f.a.id}';`);
    assert(
      pending().includes(selected),
      "actual historical recipients are not guessed from today's RSVP",
    );
    settings("PUBLICATION", recent, 0, false);
    assert(!pending().includes(recent));
    assert.throws(() => settings("PUBLICATION", recent, 0, true), /changed/);
    settings("PUBLICATION", recent, 1, true);
    assert(pending().includes(recent));
    const rule = JSON.parse(
      db
        .sql(
          `select row_to_json(r) from notification_rules r where event_id='${f.event}' order by days_before limit 1`,
        )
        .trim(),
    );
    f.action("RULE_SAVE", {
      id: rule.id,
      version: rule.version,
      title: "Título novo da regra",
      body: "Mensagem nova da regra",
      active: true,
      channels: ["IN_APP"],
    });
    const automatic = randomUUID();
    db.sql(
      `select notification_private.publish('${f.event}','${automatic}','Versão publicada imutável','Texto original','{IN_APP}','${f.admin}','AUTOMATIC','${rule.id}');`,
    );
    assert(pending().includes(automatic));
    const ruleHash = () =>
      db.sql(
        `select md5(row_to_json(r)::text) from notification_rules r where id='${rule.id}';`,
      );
    const originalRule = ruleHash();
    settings("RULE", rule.id, 0, false);
    assert.equal(ruleHash(), originalRule);
    assert(!pending().includes(automatic));
    settings("RULE", rule.id, 1, true);
    const updatedRule = JSON.parse(
      db
        .sql(
          `select row_to_json(r) from notification_rules r where id='${rule.id}'`,
        )
        .trim(),
    );
    f.action("RULE_SAVE", {
      ...updatedRule,
      title: "Outro título",
      body: "Outra mensagem",
      active: true,
    });
    assert.equal(
      call().items.find((m: any) => m.id === automatic).title,
      "Versão publicada imutável",
    );
    assert.equal(
      call().items.find((m: any) => m.id === automatic).content,
      "Texto original",
    );
    db.sql(`update notification_rules set active=false where id='${rule.id}';`);
    assert(!pending().includes(automatic));
    db.sql(`update notification_rules set active=true where id='${rule.id}';`);
    const withdrawn = publish("Retirado antes da leitura");
    f.action("NOTIFICATION_DELETE", { id: withdrawn });
    assert(!pending().includes(withdrawn));
    assert.throws(
      () => call(f.owner, f.a.id, "PRESENT", withdrawn),
      /unavailable/,
    );
    assert.equal(
      call(f.owner, f.a.id, "DISMISS", withdrawn).ok,
      true,
      "queued close after withdrawal can drain without returning content or inventing presentation",
    );
    assert.equal(
      db
        .sql(
          `select presented_at is null from notification_private.modal_receipts where message_id='${withdrawn}' and guest_id='${f.a.id}'`,
        )
        .trim(),
      "t",
    );
    // Existing scheduler still controls availability; modal preferences never publish anything.
    db.sql(
      `update events set notification_scheduling_enabled=true where id='${f.event}';`,
    );
    const schedule = randomUUID();
    f.action("NOTIFICATION_SAVE", {
      id: schedule,
      title: "Agendado",
      body: "Somente no horário",
      scheduled_at: db.sql("select clock_timestamp()+interval '1 hour'").trim(),
      channels: ["IN_APP"],
      audience: "GENERAL",
      active: true,
    });
    settings("SCHEDULE", schedule, 0, false);
    assert(!pending().includes(schedule));
    db.sql(
      `update notification_schedules set scheduled_at=clock_timestamp()-interval '1 second' where id='${schedule}';select schedule_notifications();`,
    );
    assert.equal(
      db
        .sql(`select status from notification_schedules where id='${schedule}'`)
        .trim(),
      "dispatched",
    );
    assert(!pending().includes(schedule));
    settings("SCHEDULE", schedule, 1, true);
    assert(pending().includes(schedule));
    // Unknown actor/other event can neither view nor change these settings.
    const foreign = randomUUID();
    db.sql(
      `insert into events(id,title,starts_at,timezone) values('${foreign}','Foreign',now(),'America/Sao_Paulo');insert into user_roles(event_id,user_id,role) values('${foreign}','${f.admin}','ADMIN');`,
    );
    assert.throws(
      () => settings("PUBLICATION", recent, 0, true, f.admin, foreign),
      /invalid modal source/,
    );
    assert.throws(() =>
      db.sql(
        `insert into notification_private.modal_settings(event_id,source_kind,source_id) values('${foreign}','PUBLICATION','${recent}');`,
      ),
    );
    assert.throws(
      () => call(f.owner, f.a.id, "PENDING", undefined, foreign),
      /unauthorized/,
    );
    db.sql(`update invitations set active=false where id='${f.family.id}';`);
    assert.throws(() => call(), /unauthorized/);
    db.sql(
      `update invitations set active=true,archived_at=now() where id='${f.family.id}';`,
    );
    assert.throws(() => call(), /unauthorized/);
    db.sql(
      `update invitations set archived_at=null where id='${f.family.id}';`,
    );
    const concurrent = publish("Concorrente");
    const parallel = (action: string) =>
      new Promise<void>((resolve, reject) => {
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
        let stderr = "";
        child.stdout.resume();
        child.stderr.on("data", (d) => (stderr += d));
        child.on("error", reject);
        child.on("exit", (code) =>
          code === 0 ? resolve() : reject(Error(stderr)),
        );
        child.stdin.end(
          `begin;set local role authenticated;set local request.jwt.claim.sub='${f.owner}';select portal_reminders('${f.event}',${quote(action)},'${concurrent}','${f.a.id}');commit;`,
        );
      });
    await Promise.all([parallel("PRESENT"), parallel("PRESENT")]);
    await Promise.all([parallel("DISMISS"), parallel("DISMISS")]);
    assert.equal(
      db
        .sql(
          `select count(*) from audit_logs where entity='guest_activity' and metadata->>'reminder_id'='${concurrent}'`,
        )
        .trim(),
      "2",
    );
    assert.equal(
      db
        .sql(
          `select count(*) from notification_private.modal_receipts where message_id='${concurrent}' and guest_id='${f.a.id}'`,
        )
        .trim(),
      "1",
    );
    assert(!pending().includes(concurrent));
    assert.equal(
      db
        .sql(
          "select not exists(select 1 from notification_private.ten_day_campaigns where enabled)",
        )
        .trim(),
      "t",
    );
    assert.equal(
      db
        .sql(
          "select count(*) from notification_jobs where delivery_started_at is not null",
        )
        .trim(),
      "0",
    );
    // Existing canonical guest deletion must not be blocked by the new child receipts.
    call(f.stranger, f.individual.id, "PRESENT", concurrent);
    const auditBeforeDelete = db
      .sql(
        `select count(*) from audit_logs where action='REMINDER_PRESENTED' and entity_id='${f.individual.id}'`,
      )
      .trim();
    const deletion = JSON.parse(
      db
        .sql(
          `select jsonb_build_object('guests',jsonb_build_array(jsonb_build_object('id',g.id,'version',g.version,'invitation_version',i.version))) from guests g join invitations i on i.event_id=g.event_id and i.id=g.invitation_id where g.id='${f.individual.id}'`,
        )
        .trim(),
    );
    f.action("GUEST_DELETE", deletion);
    assert.equal(
      db
        .sql(
          `select count(*) from notification_private.modal_receipts where guest_id='${f.individual.id}'`,
        )
        .trim(),
      "0",
    );
    assert.equal(
      db
        .sql(
          `select count(*) from audit_logs where action='REMINDER_PRESENTED' and entity_id='${f.individual.id}'`,
        )
        .trim(),
      auditBeforeDelete,
      "canonical deletion preserves original audit events",
    );
    console.log(
      "Portal reminders: unchanged old data/functions/RLS/campaigns; rollback, recipient snapshots, individual/cross-device persistence, ordered history, future/cancelled/deleted exclusion, source settings/CAS, scheduler independence, read semantics, authorization/event isolation and concurrent idempotence PASS",
    );
  } finally {
    db.stop();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
