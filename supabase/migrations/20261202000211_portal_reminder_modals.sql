begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
-- Existing messages and recipient snapshots remain the only source of reminders.
-- This index is referential support; the existing schedule PK already guarantees uniqueness.
create unique index portal_reminder_schedule_event_identity on public.notification_schedules(event_id,id);
create table notification_private.modal_settings(
 event_id uuid not null references public.events(id) on delete cascade,
 source_kind text not null check(source_kind in ('RULE','SCHEDULE','PUBLICATION')),
 source_id uuid not null,
 rule_id uuid generated always as (case when source_kind='RULE' then source_id end) stored,
 schedule_id uuid generated always as (case when source_kind='SCHEDULE' then source_id end) stored,
 message_id uuid generated always as (case when source_kind='PUBLICATION' then source_id end) stored,
 enabled boolean not null default true,version integer not null default 0,
 updated_at timestamptz not null default clock_timestamp(),
 primary key(event_id,source_kind,source_id),
 foreign key(event_id,rule_id) references public.notification_rules(event_id,id) on delete cascade,
 foreign key(event_id,schedule_id) references public.notification_schedules(event_id,id) on delete cascade,
 foreign key(event_id,message_id) references public.messages(event_id,id) on delete cascade
);
create table notification_private.modal_receipts(
 event_id uuid not null,message_id uuid not null,guest_id uuid not null,
 presented_at timestamptz,dismissed_at timestamptz,
 primary key(event_id,message_id,guest_id),
 foreign key(event_id,message_id) references public.messages(event_id,id) on delete cascade,
 foreign key(event_id,guest_id) references public.guests(event_id,id) on delete cascade,
 check(presented_at is not null or dismissed_at is not null)
);
alter table notification_private.modal_settings enable row level security;
alter table notification_private.modal_receipts enable row level security;
revoke all on notification_private.modal_settings,notification_private.modal_receipts from public,anon,authenticated,service_role;

create function notification_private.modal_guest(p_event uuid) returns uuid language sql stable security definer set search_path=pg_catalog as $$
 select g.id from public.invitation_sessions s
 join public.guests g on g.event_id=s.event_id and g.id=s.profile_guest_id and g.invitation_id=s.invitation_id
 where auth.uid() is not null and public.event_role(p_event)='GUEST' and s.event_id=p_event and s.user_id=auth.uid()
 and s.invitation_id=public.my_invitation(p_event) and g.profile_confirmed_at is not null
$$;
revoke all on function notification_private.modal_guest(uuid) from public,anon,authenticated,service_role;

create view notification_private.modal_publications with(security_invoker=true) as
 select m.id,m.event_id,m.notification_title as title,m.content,m.published_at
 from public.messages m
 left join public.notification_rules r on r.id=m.notification_rule_id and r.event_id=m.event_id
 left join public.notification_schedules s on s.id=m.id and s.event_id=m.event_id
 left join notification_private.modal_settings pm on pm.event_id=m.event_id and pm.source_kind='PUBLICATION' and pm.source_id=m.id
 left join notification_private.modal_settings pr on pr.event_id=m.event_id and pr.source_kind='RULE' and pr.source_id=r.id
 left join notification_private.modal_settings ps on ps.event_id=m.event_id and ps.source_kind='SCHEDULE' and ps.source_id=s.id
 where m.from_admin and m.deleted_at is null and m.published_at<=clock_timestamp()
 and m.notification_title is not null and m.notification_origin in ('MANUAL','AUTOMATIC')
 and (m.notification_rule_id is null and m.notification_origin='MANUAL' or r.id is not null and r.active)
 and (s.id is null or s.active and s.status='dispatched')
 and coalesce(pm.enabled,true) and coalesce(pr.enabled,true) and coalesce(ps.enabled,true);
revoke all on notification_private.modal_publications from public,anon,authenticated,service_role;

create function notification_private.modal_allowed(p_event uuid,p_message uuid,p_guest uuid) returns boolean language sql volatile security definer set search_path=pg_catalog as $$
 select p_guest=notification_private.modal_guest(p_event) and exists(
 select 1 from notification_private.modal_publications m
 join public.message_recipients mr on mr.event_id=m.event_id and mr.message_id=m.id and mr.guest_id=p_guest
 where m.event_id=p_event and m.id=p_message and public.can_read_message(p_event,m.id))
$$;
revoke all on function notification_private.modal_allowed(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.portal_reminder_settings(p_event uuid,p_kind text default null,p_source uuid default null,p_version integer default null,p_enabled boolean default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare cfg notification_private.modal_settings;
begin
 if auth.uid() is null or public.event_role(p_event) is distinct from 'ADMIN' then raise exception 'unauthorized';end if;
 if p_kind is not null then
  if p_kind not in ('RULE','SCHEDULE','PUBLICATION') or p_source is null or p_version is null or p_version<0 or p_enabled is null then raise exception 'invalid modal setting';end if;
  if not(case p_kind
   when 'RULE' then exists(select 1 from public.notification_rules where event_id=p_event and id=p_source)
   when 'SCHEDULE' then exists(select 1 from public.notification_schedules where event_id=p_event and id=p_source)
   when 'PUBLICATION' then exists(select 1 from public.messages where event_id=p_event and id=p_source and from_admin and published_at is not null and notification_origin is not null)
   else false end) then raise exception 'invalid modal source';end if;
  perform pg_advisory_xact_lock(hashtextextended('portal-reminders:'||p_event,0));
  insert into notification_private.modal_settings(event_id,source_kind,source_id) values(p_event,p_kind,p_source) on conflict do nothing;
  select * into strict cfg from notification_private.modal_settings where event_id=p_event and source_kind=p_kind and source_id=p_source for update;
  if cfg.version<>p_version then raise exception 'portal setting changed';end if;
  update notification_private.modal_settings set enabled=p_enabled,version=version+1,updated_at=clock_timestamp()
  where event_id=p_event and source_kind=p_kind and source_id=p_source;
  insert into public.audit_logs(event_id,actor,action,entity,entity_id,metadata)
  values(p_event,auth.uid(),'REMINDER_MODAL_CONFIGURED','notification_modal_settings',p_source,jsonb_build_object('source_kind',p_kind,'enabled',p_enabled,'version',cfg.version+1));
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('kind',source_kind,'id',source_id,'enabled',enabled,'version',version) order by source_kind,source_id),'[]') from notification_private.modal_settings where event_id=p_event);
end $$;
revoke all on function public.portal_reminder_settings(uuid,text,uuid,integer,boolean) from public,anon,authenticated,service_role;
grant execute on function public.portal_reminder_settings(uuid,text,uuid,integer,boolean) to authenticated;

create function public.portal_reminders(p_event uuid,p_action text default 'PENDING',p_message uuid default null,p_guest uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare gid uuid; changed_at timestamptz; chosen public.guests; msg public.messages; mode text;
begin
 gid=notification_private.modal_guest(p_event);
 if gid is null or p_guest is distinct from gid then raise exception 'unauthorized';end if;
 if p_action is null or p_action not in ('PENDING','PRESENT','DISMISS') then raise exception 'invalid modal action';end if;
 -- Coordinate ONLY modal preferences and acknowledgments, not publication/dispatch workers.
 perform pg_advisory_xact_lock_shared(hashtextextended('portal-reminders:'||p_event,0));
 if p_action='PENDING' then
  return (with pending as materialized (
   select m.* from notification_private.modal_publications m
   where m.event_id=p_event and notification_private.modal_allowed(p_event,m.id,gid)
   and not exists(select 1 from notification_private.modal_receipts a where a.event_id=p_event and a.message_id=m.id and a.guest_id=gid and a.dismissed_at is not null)
  ) select jsonb_build_object('total',(select count(*) from pending),'items',(select coalesce(jsonb_agg(to_jsonb(x) order by x.published_at,x.id),'[]') from (select id,title,content,published_at from pending order by published_at,id limit 20)x)));
 end if;
 if p_message is null then raise exception 'reminder unavailable';end if;
 -- Match the existing guest -> message lock order used by notification deletion.
 perform 1 from public.guests where event_id=p_event and id=gid for key share;
 perform 1 from public.messages where event_id=p_event and id=p_message for share;
 if p_action='PRESENT' then
  if not coalesce(notification_private.modal_allowed(p_event,p_message,gid),false) then raise exception 'reminder unavailable';end if;
 else
  -- A close queued before withdrawal may still acknowledge its own historical recipient.
  -- This never returns content, publishes anything or invents a presentation.
  if not exists(select 1 from public.messages m join public.message_recipients r on r.event_id=m.event_id and r.message_id=m.id and r.guest_id=gid
   where m.event_id=p_event and m.id=p_message and m.from_admin and m.published_at<=clock_timestamp() and m.notification_origin is not null) then raise exception 'reminder unavailable';end if;
 end if;
 select * into strict msg from public.messages where event_id=p_event and id=p_message;
 if p_action='PRESENT' then
  insert into notification_private.modal_receipts(event_id,message_id,guest_id,presented_at) values(p_event,p_message,gid,clock_timestamp())
  on conflict(event_id,message_id,guest_id) do update set presented_at=excluded.presented_at
  where modal_receipts.presented_at is null and modal_receipts.dismissed_at is null
  returning presented_at into changed_at;
 else
  -- Explicit dismissal can be queued if connectivity fails after presentation.
  -- Never invent a presentation or a reading timestamp when that acknowledgment was lost.
  insert into notification_private.modal_receipts(event_id,message_id,guest_id,dismissed_at) values(p_event,p_message,gid,clock_timestamp())
  on conflict(event_id,message_id,guest_id) do update set dismissed_at=excluded.dismissed_at
  where modal_receipts.dismissed_at is null returning dismissed_at into changed_at;
 end if;
 if changed_at is not null then
  select * into strict chosen from public.guests where event_id=p_event and id=gid;
  select activity_access_mode into mode from public.invitation_sessions where event_id=p_event and user_id=auth.uid();
  insert into public.audit_logs(event_id,actor,action,entity,entity_id,metadata,created_at)
  values(p_event,auth.uid(),case p_action when 'PRESENT' then 'REMINDER_PRESENTED' else 'REMINDER_DISMISSED' end,'guest_activity',gid,
   jsonb_strip_nulls(jsonb_build_object('guest_id',gid,'guest_name',chosen.name,'actor_guest_id',gid,'actor_name',chosen.name,'actor_role','GUEST','access_mode',mode,
   'reminder_id',p_message,'reminder_title',msg.notification_title,'device',guest_activity_private.request_device())),changed_at);
 end if;
 return jsonb_build_object('ok',true,'duplicate',changed_at is null);
end $$;
revoke all on function public.portal_reminders(uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.portal_reminders(uuid,text,uuid,uuid) to authenticated;

-- Preserve the existing historical projection; append only the reminder title.
create or replace view guest_activity_private.history with (security_invoker=true) as
with rsvp_rows as (
 select a.*,coalesce(r.guest_id,(a.metadata->>'guest_id')::uuid,
 (select max(b.entity_id::text)::uuid from public.audit_logs b
 where b.event_id=a.event_id and b.actor=a.actor and b.created_at=a.created_at
 and b.entity='guests' and b.action='GUEST_RSVP_SET'
 having count(*)=1 and (select count(*) from public.audit_logs same
 where same.event_id=a.event_id and same.actor=a.actor and same.created_at=a.created_at
 and same.entity='rsvps' and same.action='UPDATE')=1)) as legacy_guest_id,
 r.responded_at,r.status as current_status,r.source,
 (select count(*) from public.audit_logs same where same.event_id=a.event_id and same.entity='rsvps' and same.action='UPDATE' and same.entity_id=a.entity_id and same.created_at=a.created_at) as updates_at_time
 from public.audit_logs a left join public.rsvps r on r.event_id=a.event_id and r.id=a.entity_id
 where a.entity='rsvps' and a.action in ('UPDATE','INSERT')
), changes as (
 select a.id,a.event_id,a.created_at,
 case when a.metadata ? 'activity_version' then a.metadata else
 jsonb_strip_nulls(jsonb_build_object('guest_id',a.legacy_guest_id,
 'next',coalesce(admin.next,case when a.source='APP' and a.responded_at=a.created_at then case when a.current_status='PENDING' then 'MAYBE' else a.current_status::text end end),
 'previous',admin.previous,'actor_role',case when admin.next is not null then 'ADMIN' end)) end as info,
 'RSVP'::text as kind,not(a.metadata ? 'activity_version') as historical
 from rsvp_rows a
 left join lateral (
 select max(b.metadata->>'next') as next,max(b.metadata->>'previous') as previous
 from public.audit_logs b where b.event_id=a.event_id and b.entity='guests' and b.action='GUEST_RSVP_SET'
 and b.entity_id=a.legacy_guest_id and b.created_at=a.created_at and a.updates_at_time=1
 having count(*)=1
 ) admin on true
 where ((a.metadata ? 'activity_version' and (a.metadata->>'status_changed')::boolean)
 or (not(a.metadata ? 'activity_version') and a.action='UPDATE'))
 and not exists(select 1 from public.audit_logs recovered where recovered.event_id=a.event_id and recovered.entity='guest_activity' and recovered.metadata ? 'source_audit_id' and recovered.metadata->>'source_audit_id'=a.id::text)
 union all
 select b.id,b.event_id,b.created_at,b.metadata||jsonb_build_object('guest_id',b.entity_id,'actor_role','ADMIN'),'RSVP',true
 from public.audit_logs b where b.entity='guests' and b.action='GUEST_RSVP_SET'
 and not exists(select 1 from public.audit_logs recovered where recovered.event_id=b.event_id and recovered.entity='guest_activity' and recovered.metadata ? 'source_audit_id' and recovered.metadata->>'source_audit_id'=b.id::text)
 and not exists(select 1 from public.audit_logs recovered where recovered.event_id=b.event_id and recovered.entity='guest_activity' and recovered.metadata ? 'source_companion_id' and recovered.metadata->>'source_companion_id'=b.id::text)
 and not exists(select 1 from rsvp_rows a where a.event_id=b.event_id and a.created_at=b.created_at and coalesce((a.metadata->>'guest_id')::uuid,a.legacy_guest_id)=b.entity_id and (a.updates_at_time=1 or a.metadata ? 'activity_version'))
 union all
 select coalesce((a.metadata->>'source_audit_id')::uuid,a.id),a.event_id,a.created_at,a.metadata,a.action,coalesce((a.metadata->>'historical')::boolean,false) from public.audit_logs a where a.entity='guest_activity'
 union all
 select a.id,a.event_id,a.created_at,jsonb_build_object('invitation_name',i.name),'LOGIN',true
 from public.audit_logs a left join public.invitations i on i.event_id=a.event_id and i.id=a.entity_id
 where a.entity='invitations' and a.action='ACTIVATION'
 and not exists(select 1 from public.audit_logs recovered where recovered.event_id=a.event_id and recovered.entity='guest_activity' and recovered.metadata ? 'source_audit_id' and recovered.metadata->>'source_audit_id'=a.id::text)
 and not exists(select 1 from public.audit_logs linked where linked.event_id=a.event_id and linked.entity='guest_activity' and linked.action='LOGIN' and linked.metadata->>'source_activation_id'=a.id::text)
)
select c.id,c.event_id,c.created_at,c.kind,c.historical,
 (c.info->>'guest_id')::uuid as guest_id,
 coalesce(c.info->>'guest_name',g.name) as guest_name,
 c.info->>'invitation_name' as invitation_name,
 c.info->>'next' as status,c.info->>'previous' as previous_status,
 c.info->>'actor_role' as actor_role,c.info->>'actor_guest_id' as actor_guest_id,c.info->>'actor_name' as actor_name,
 c.info->>'access_mode' as access_mode,c.info->>'device' as device,c.info->>'ip' as ip,
 g.id is not null as editable,c.info->>'screen_name' as screen_name,c.info->>'reminder_title' as reminder_title
from changes c left join public.guests g on g.event_id=c.event_id and g.id=(c.info->>'guest_id')::uuid;


commit;
