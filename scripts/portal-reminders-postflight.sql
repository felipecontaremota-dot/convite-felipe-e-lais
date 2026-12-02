-- Read-only inspection. No authentication impersonation or guest activity is performed.
select c.relname,c.relrowsecurity,
 not has_table_privilege('anon',c.oid,'SELECT') as anon_denied,
 not has_table_privilege('authenticated',c.oid,'SELECT') as authenticated_denied,
 not has_table_privilege('service_role',c.oid,'SELECT') as service_direct_denied
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='notification_private' and c.relname in ('modal_settings','modal_receipts');
select n.nspname,p.proname,p.prosecdef,p.proconfig,
 has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
 has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
 has_function_privilege('service_role',p.oid,'EXECUTE') as service_direct_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in ('portal_reminders','portal_reminder_settings'))
or (n.nspname='notification_private' and p.proname in ('modal_guest','modal_allowed'));
select count(*) as orphan_receipts from notification_private.modal_receipts a
left join public.guests g on g.event_id=a.event_id and g.id=a.guest_id
left join public.messages m on m.event_id=a.event_id and m.id=a.message_id
where g.id is null or m.id is null;
select e.id,e.notification_email_enabled,e.notification_push_enabled,e.notification_scheduling_enabled
from public.events e;
select enabled,state,started_at from notification_private.ten_day_campaigns;
select (select count(*) from public.guests) as guests,
(select count(*) from public.invitations) as invitations,
(select count(*) from public.rsvps) as rsvps,
(select count(*) from public.checkins) as checkins,
(select count(*) from public.audit_logs) as audit_records;
select p.title,p.published_at,count(r.guest_id) as historical_recipients
from notification_private.modal_publications p
join public.message_recipients r on r.event_id=p.event_id and r.message_id=p.id
group by p.id,p.event_id,p.title,p.published_at order by p.published_at,p.id;
