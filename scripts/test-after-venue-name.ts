// All writes target a disposable local PostgreSQL database. Never production.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { TestPostgres } from "../tests/support/postgres";
import { ticketFixture } from "../tests/support/ticket-fixture";
async function main() {
  const db = new TestPostgres();
  try {
    // Matches production before both pending changes; no dependency on notifications.
    await db.start("pre-portal-reminders");
    const portalMigration = readdirSync("supabase/migrations").find((name) =>
      name.endsWith("_portal_reminder_modals.sql"),
    )!;
    db.sql(readFileSync("supabase/migrations/" + portalMigration, "utf8"));
    const f = ticketFixture(db);
    const state = (uid = f.admin, event = f.event) =>
      db.rpc(uid, "after_snapshot", { p_event: event });
    const values = {
      name: "Airbnb",
      message: "Mensagem original",
      address: "Endereço original",
      location_url: "https://maps.google.com/original",
      gps_url: "https://waze.com/original",
      latitude: -16,
      longitude: -49,
      visibility: "SELECTED",
      release_at: null,
      guest_ids: [f.a.id],
    };
    const save = (
      payload: object,
      version = state().version,
      uid = f.admin,
      event = f.event,
    ) =>
      db.rpc(uid, "after_save", {
        p_event: event,
        p_version: version,
        p_values: payload,
      });
    save(values);
    const before = state();
    const digest = () =>
      db
        .sql(
          `select jsonb_build_object(
      'settings',(select md5(jsonb_agg(to_jsonb(s)-'venue_name' order by event_id)::text) from after_private.settings s),
      'grants',(select md5(jsonb_agg(to_jsonb(g) order by event_id,guest_id)::text) from after_private.allowed_guests g),
      'policies',(select md5(jsonb_agg(to_jsonb(p) order by schemaname,tablename,policyname)::text) from pg_policies p),
      'audit',(select md5(jsonb_agg(to_jsonb(a) order by id)::text) from audit_logs a),
      'guests',(select md5(jsonb_agg(to_jsonb(g) order by id)::text) from guests g),
      'rsvps',(select md5(jsonb_agg(to_jsonb(r) order by id)::text) from rsvps r),
      'event',(select md5(jsonb_agg(to_jsonb(e) order by id)::text) from events e),
      'other_functions',(select md5(jsonb_agg(jsonb_build_object('oid',p.oid,'body',pg_get_functiondef(p.oid),'acl',p.proacl) order by p.oid)::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','after_private','notification_private') and p.prokind='f' and p.proname not in ('after_snapshot','after_save')),
      'acl',(select jsonb_agg(jsonb_build_object('name',proname,'acl',proacl,'config',proconfig) order by proname) from pg_proc p where oid in ('public.after_snapshot(uuid)'::regprocedure,'public.after_save(uuid,integer,jsonb)'::regprocedure)))`,
        )
        .trim();
    const original = digest();
    const migration = readdirSync("supabase/migrations").find((n) =>
      n.endsWith("_after_venue_name.sql"),
    )!;
    const sql = readFileSync("supabase/migrations/" + migration, "utf8");
    db.sql(sql.replace(/commit;\s*$/, "rollback;"));
    assert.equal(digest(), original);
    assert.equal(state().venue_name, undefined);
    db.sql(sql);
    assert.equal(
      digest(),
      original,
      "existing values, permissions, functions, guests and audit preserved",
    );
    assert.equal(state().venue_name, "AnaLu Eventos e Decorações");
    const { venue_name, ...after } = state();
    assert.equal(venue_name, "AnaLu Eventos e Decorações");
    assert.deepEqual(after, before);
    assert.equal(state(f.owner).venue_name, venue_name);
    assert.equal(state(f.staff), null);
    assert.equal(state(f.stranger), null);
    assert.equal(state(f.admin, randomUUID()), null);
    assert.equal(state(f.owner, randomUUID()), null);
    save({ ...values, venue_name: "  Espaço personalizado 💙  " });
    assert.equal(state().venue_name, "Espaço personalizado 💙");
    assert.equal(state(f.owner).name, "Airbnb");
    assert.equal(state(f.owner).venue_name, "Espaço personalizado 💙");
    assert.equal(state(f.owner).gps_url, values.gps_url);
    assert.equal(state(f.owner).location_url, values.location_url);
    assert.equal(state(f.owner).address, values.address);
    save(values); // Already-open clients omit the new key: preserve configured value.
    assert.equal(state().venue_name, "Espaço personalizado 💙");
    for (const value of [null, "", "   ", "x".repeat(121), 123, false]) {
      assert.throws(() => save({ ...values, venue_name: value }));
      assert.equal(state().venue_name, "Espaço personalizado 💙");
    }
    assert.throws(
      () => save({ ...values, venue_name: "Stale" }, before.version),
      /changed/,
    );
    for (const uid of [f.owner, f.staff, f.stranger])
      assert.throws(
        () =>
          save({ ...values, venue_name: "Forbidden" }, state().version, uid),
        /unauthorized/,
      );
    assert.throws(
      () =>
        save(
          { ...values, venue_name: "Foreign event" },
          0,
          f.admin,
          randomUUID(),
        ),
      /unauthorized/,
    );
    for (const role of ["anon", "authenticated"])
      assert.throws(() =>
        db.sql(
          `set role ${role};select venue_name from after_private.settings`,
        ),
      );
    assert.throws(() =>
      db.sql(`set role anon;select after_snapshot('${f.event}')`),
    );
    db.sql(
      `begin;delete from after_private.settings where event_id='${f.event}';select after_snapshot('${f.event}');rollback;`,
    );
    assert.equal(
      db
        .sql(
          "select to_regclass('notification_private.publication_sources') is null",
        )
        .trim(),
      "t",
    );
    console.log(
      "After venue name: production baseline upgrade/rollback, independent name/default, persistence, old client compatibility, validation/CAS, RLS/ACL and unchanged settings, grants, audit, notification functions and Local data PASS",
    );
  } finally {
    db.stop();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
