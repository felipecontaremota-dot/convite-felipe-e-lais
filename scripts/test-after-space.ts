// All data and writes target a disposable database, never production.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { TestPostgres } from "../tests/support/postgres";
import { ticketFixture } from "../tests/support/ticket-fixture";
async function main() {
  const db = new TestPostgres();
  try {
    await db.start("pre-after");
    const f = ticketFixture(db);
    const state = (uid = f.admin, event = f.event) =>
      db.rpc(uid, "after_snapshot", { p_event: event });
    const save = (values: Record<string, unknown>, version = state().version) =>
      db.rpc(f.admin, "after_save", {
        p_event: f.event,
        p_version: version,
        p_values: values,
      });
    const baseline = db.sql(
      "select jsonb_build_object('guests',(select md5(jsonb_agg(to_jsonb(g) order by id)::text) from guests g),'rsvps',(select md5(jsonb_agg(to_jsonb(r) order by id)::text) from rsvps r),'event',(select md5(jsonb_agg(to_jsonb(e) order by id)::text) from events e),'rules',(select md5(jsonb_agg(to_jsonb(n) order by id)::text) from notification_rules n));",
    );
    const oldBodies = db.sql(
      "select md5(jsonb_agg(jsonb_build_object('oid',p.oid,'acl',p.proacl,'body',pg_get_functiondef(p.oid)) order by p.oid)::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('app_snapshot','app_mutate','admin_action','redeem_invitation_link','redeem_invitation_by_name','schedule_notifications');",
    );
    const path = readdirSync("supabase/migrations").find((f) =>
      f.endsWith("_after_guest_space.sql"),
    )!;
    const sql = readFileSync("supabase/migrations/" + path, "utf8");
    db.sql(sql.replace(/commit;\s*$/, "rollback;"));
    assert.equal(
      db.sql("select to_regnamespace('after_private') is null").trim(),
      "t",
    );
    db.sql(sql);
    assert.equal(
      db.sql(
        "select jsonb_build_object('guests',(select md5(jsonb_agg(to_jsonb(g) order by id)::text) from guests g),'rsvps',(select md5(jsonb_agg(to_jsonb(r) order by id)::text) from rsvps r),'event',(select md5(jsonb_agg(to_jsonb(e) order by id)::text) from events e),'rules',(select md5(jsonb_agg(to_jsonb(n) order by id)::text) from notification_rules n));",
      ),
      baseline,
    );
    assert.equal(
      db.sql(
        "select md5(jsonb_agg(jsonb_build_object('oid',p.oid,'acl',p.proacl,'body',pg_get_functiondef(p.oid)) order by p.oid)::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('app_snapshot','app_mutate','admin_action','redeem_invitation_link','redeem_invitation_by_name','schedule_notifications');",
      ),
      oldBodies,
    );
    assert.equal(state().name, "Airbnb");
    assert.equal(state(f.owner), null);
    assert.equal(state(f.staff), null);
    const values = {
      name: "Airbnb",
      message: "Primeiro parágrafo\n\nSegundo parágrafo.",
      address: "Endereço de teste restrito",
      location_url: "https://maps.google.com/test",
      gps_url: "https://waze.com/test",
      latitude: -16,
      longitude: -49,
      visibility: "SELECTED",
      release_at: null,
      guest_ids: [f.a.id],
    };
    save(values);
    assert.equal(state(f.owner).address, values.address);
    assert.equal(state(f.owner).management, undefined);
    assert.equal(state(f.stranger), null);
    db.sql(
      `update invitation_sessions set profile_guest_id='${f.b.id}' where user_id='${f.secondDevice}';`,
    );
    assert.equal(state(f.secondDevice), null, "grant never expands to family");
    for (const uid of [f.owner, f.staff, f.stranger, randomUUID()])
      assert.throws(() =>
        db.rpc(uid, "after_save", {
          p_event: f.event,
          p_version: state().version,
          p_values: values,
        }),
      );
    assert.throws(() =>
      db.sql(`set role anon;select after_snapshot('${f.event}');`),
    );
    assert.throws(() =>
      db.sql("set role authenticated;select * from after_private.settings;"),
    );
    assert.throws(() =>
      db.sql(
        "set role authenticated;select * from after_private.allowed_guests;",
      ),
    );
    assert.throws(() =>
      save({ ...values, location_url: "javascript:alert(1)" }),
    );
    assert.throws(() => save({ ...values, latitude: 5, longitude: null }));
    assert.throws(() => save({ ...values, guest_ids: [randomUUID()] }));
    assert.throws(() => save(values, 0));
    const activity = (uid = f.owner, request = randomUUID()) =>
      db.rpc(uid, "record_guest_activity", {
        p_event: f.event,
        p_kind: "AFTER",
        p_request: request,
      });
    const request = randomUUID();
    assert.equal(activity(f.owner, request).recorded, true);
    assert.equal(activity(f.owner, request).duplicate, true);
    assert.equal(activity(f.secondDevice).recorded, false);
    const history = db.rpc(f.admin, "guest_activity_history", {
      p_event: f.event,
    });
    assert.equal(
      history.items.filter((a: any) => a.kind === "AFTER").length,
      1,
    );
    assert.equal(
      history.items.find((a: any) => a.kind === "AFTER").screen_name,
      "Airbnb",
    );
    save({ ...values, name: "After", message: "<script>literal</script>" });
    assert.equal(state(f.owner).name, "After");
    assert.equal(state(f.owner).message, "<script>literal</script>");
    assert.equal(
      db
        .rpc(f.admin, "guest_activity_history", { p_event: f.event })
        .items.find((a: any) => a.kind === "AFTER").screen_name,
      "Airbnb",
      "historical label stays unchanged",
    );
    save({ ...values, guest_ids: [f.a.id, f.b.id] });
    assert(state(f.secondDevice));
    save({ ...values, visibility: "ADMINS" });
    assert.equal(state(f.owner), null);
    assert(state());
    save({ ...values, visibility: "ALL", guest_ids: [] });
    assert(state(f.owner));
    assert(state(f.secondDevice));
    assert(state(f.stranger));
    assert.equal(state(f.staff), null);
    db.sql(`update invitations set active=false where id='${f.family.id}';`);
    assert.equal(
      state(f.owner),
      null,
      "inactive invitation cannot access After",
    );
    db.sql(
      `update invitations set active=true,archived_at=now() where id='${f.family.id}';`,
    );
    assert.equal(
      state(f.owner),
      null,
      "archived invitation cannot access After",
    );
    db.sql(
      `update invitations set archived_at=null where id='${f.family.id}';update guests set profile_confirmed_at=null where id='${f.a.id}';`,
    );
    assert.equal(
      state(f.owner),
      null,
      "unconfirmed individual identity cannot read private content",
    );
    db.sql(
      `update guests set profile_confirmed_at=now() where id='${f.a.id}';`,
    );
    save({ ...values, visibility: "CONFIRMED", guest_ids: [] });
    assert(state(f.owner));
    db.sql(`update rsvps set status='DECLINED' where guest_id='${f.a.id}';`);
    assert.equal(state(f.owner), null);
    assert(state(f.secondDevice));
    db.sql(
      `update rsvps set status='PENDING',responded_at=now() where guest_id='${f.a.id}';`,
    );
    assert.equal(state(f.owner), null);
    save(values);
    const future = db.sql("select clock_timestamp()+interval '1 hour'").trim();
    save({ ...values, release_at: future });
    assert.equal(state(f.owner), null);
    assert(state(), "ADMIN bypasses release time");
    assert.equal(activity().recorded, false);
    db.sql(
      "update after_private.settings set release_at=clock_timestamp()-interval '1 second';",
    );
    assert(state(f.owner));
    save({ ...values, guest_ids: [] });
    assert.equal(state(f.owner), null);
    assert.equal(activity().recorded, false);
    // Two ADMIN editors saving the same version: exactly one succeeds.
    const version = state().version;
    const concurrentSave = () =>
      new Promise<boolean>((resolve, reject) => {
        const command = db.ci ? "sudo" : "docker";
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
        const child = spawn(command, args);
        child.stdout.resume();
        child.stderr.resume();
        child.on("error", reject);
        child.on("exit", (code) => resolve(code === 0));
        child.stdin.end(
          `begin;set local role authenticated;set local request.jwt.claim.sub='${f.admin}';select public.after_save('${f.event}',${version},'${JSON.stringify(values).replaceAll("'", "''")}'::jsonb);commit;`,
        );
      });
    assert.equal(
      (await Promise.all([concurrentSave(), concurrentSave()])).filter(Boolean)
        .length,
      1,
    );
    assert.equal(state().version, version + 1);
    // A subsequent revoked request must not read content or append activity.
    save({ ...values, guest_ids: [] });
    assert.equal(state(f.owner), null);
    assert.equal(activity().recorded, false);
    const foreign = randomUUID();
    db.sql(
      `insert into events(id,title,starts_at,timezone) values('${foreign}','Foreign',now(),'America/Sao_Paulo');`,
    );
    assert.equal(state(f.owner, foreign), null);
    assert.throws(() =>
      db.rpc(f.admin, "after_save", {
        p_event: foreign,
        p_version: 0,
        p_values: values,
      }),
    );
    const raw = db.rpc(f.owner, "app_snapshot", { p_event: f.event });
    assert(
      !JSON.stringify(raw).includes(values.address),
      "normal snapshots never receive restricted content",
    );
    assert(!JSON.stringify(raw).includes("allowed_guests"));
    // Existing route recorder and RSVP model stay functional.
    assert.equal(
      db.rpc(f.owner, "record_guest_activity", {
        p_event: f.event,
        p_kind: "LOCAL",
        p_request: randomUUID(),
      }).recorded,
      true,
    );
    console.log(
      "After space: incremental rollback/integrity, unchanged old RPCs, individual family identity, ADMIN-only editing, RLS/ACL, all modes, backend time, revocation, private snapshots, history label/idempotence and event isolation PASS",
    );
  } finally {
    db.stop();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
