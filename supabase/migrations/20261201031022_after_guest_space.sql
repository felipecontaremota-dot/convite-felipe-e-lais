begin;
set local lock_timeout='3s';set local statement_timeout='30s';
create schema after_private;
revoke all on schema after_private from public,anon,authenticated,service_role;
create table after_private.settings(
 event_id uuid primary key references public.events(id) on delete cascade,
 name text not null default 'Airbnb' check(length(trim(name)) between 1 and 32),
 message text not null default '' check(length(message)<=4000),
 address text check(length(address)<=3000),location_url text,gps_url text,
 latitude double precision,longitude double precision,
 visibility text not null default 'ADMINS' check(visibility in ('ADMINS','SELECTED','CONFIRMED','ALL')),
 release_at timestamptz,version integer not null default 1,
 check((latitude is null and longitude is null) or (latitude is not null and longitude is not null and latitude between -90 and 90 and longitude between -180 and 180))
);
create table after_private.allowed_guests(
 event_id uuid not null references after_private.settings(event_id) on delete cascade,
 guest_id uuid not null,primary key(event_id,guest_id),
 foreign key(event_id,guest_id) references public.guests(event_id,id) on delete cascade
);
alter table after_private.settings enable row level security;
alter table after_private.allowed_guests enable row level security;
revoke all on after_private.settings,after_private.allowed_guests from public,anon,authenticated,service_role;
-- Closed by default. Initial production selection is a separate, explicit configuration,
-- using the verified real guest UUID. No names/IDs are permanent authorization conditions.
insert into after_private.settings(event_id) select id from public.events;
create function after_private.allowed(p_event uuid) returns boolean language sql volatile security definer set search_path=pg_catalog as $$
 select coalesce(public.event_role(p_event)='ADMIN' or public.event_role(p_event)='GUEST' and exists(
 select 1 from after_private.settings cfg
 join public.invitation_sessions s on s.event_id=cfg.event_id and s.user_id=auth.uid()
 join public.guests g on g.event_id=s.event_id and g.id=s.profile_guest_id and g.invitation_id=s.invitation_id
 where cfg.event_id=p_event and s.invitation_id=public.my_invitation(p_event) and g.profile_confirmed_at is not null
 and (cfg.release_at is null or clock_timestamp()>=cfg.release_at)
 and (cfg.visibility='ALL'
 or cfg.visibility='SELECTED' and exists(select 1 from after_private.allowed_guests a where a.event_id=cfg.event_id and a.guest_id=g.id)
 or cfg.visibility='CONFIRMED' and exists(select 1 from public.rsvps r where r.event_id=g.event_id and r.guest_id=g.id and r.status='CONFIRMED'))),false)
$$;
revoke all on function after_private.allowed(uuid) from public,anon,authenticated,service_role;
create function public.after_snapshot(p_event uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare cfg after_private.settings; result jsonb;begin
 if auth.uid() is null then return null;end if;
 -- Keep permission and content reads on the same configuration version.
 select * into cfg from after_private.settings where event_id=p_event for share;
 if not after_private.allowed(p_event) then return null;end if;
 if cfg.event_id is null then
  if public.event_role(p_event)<>'ADMIN' then return null;end if;
  return jsonb_build_object('name','Airbnb','message','','address',null,'location_url',null,'gps_url',null,'latitude',null,'longitude',null,'version',0,
   'management',jsonb_build_object('visibility','ADMINS','release_at',null,'guest_ids','[]'::jsonb));
 end if;
 result=jsonb_build_object('name',cfg.name,'message',cfg.message,'address',cfg.address,'location_url',cfg.location_url,'gps_url',cfg.gps_url,'latitude',cfg.latitude,'longitude',cfg.longitude,'version',cfg.version);
 if public.event_role(p_event)='ADMIN' then
  result=result||jsonb_build_object('management',jsonb_build_object('visibility',cfg.visibility,'release_at',cfg.release_at,
   'guest_ids',(select coalesce(jsonb_agg(guest_id order by guest_id),'[]') from after_private.allowed_guests where event_id=p_event)));
 end if;
 return result;
end $$;
revoke all on function public.after_snapshot(uuid) from public,anon,service_role;
grant execute on function public.after_snapshot(uuid) to authenticated;
create function after_private.safe_url(p_url text) returns boolean language sql immutable set search_path=pg_catalog as $$
 select p_url is null or length(p_url)<=2048 and p_url ~* '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$'
$$;
revoke all on function after_private.safe_url(text) from public,anon,authenticated,service_role;
create function public.after_save(p_event uuid,p_version integer,p_values jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare cfg after_private.settings; ids uuid[]; location text; gps text;begin
 if auth.uid() is null or public.event_role(p_event) is distinct from 'ADMIN' then raise exception 'unauthorized';end if;
 if p_version is null or jsonb_typeof(p_values->'guest_ids') is distinct from 'array' or length(trim(p_values->>'name')) not between 1 and 32
 or p_values->>'name' is null or p_values->>'message' is null or length(p_values->>'message')>4000
 or p_values->>'visibility' is null or p_values->>'visibility' not in ('ADMINS','SELECTED','CONFIRMED','ALL') then raise exception 'invalid after configuration';end if;
 location=nullif(trim(p_values->>'location_url'),'');gps=nullif(trim(p_values->>'gps_url'),'');
 if not after_private.safe_url(location) or not after_private.safe_url(gps) then raise exception 'invalid after URL';end if;
 select coalesce(array_agg(distinct value::uuid),'{}') into ids from jsonb_array_elements_text(p_values->'guest_ids');
 if exists(select 1 from unnest(ids) id where not exists(select 1 from public.guests g where g.id=id and g.event_id=p_event)) then raise exception 'invalid after guest';end if;
 insert into after_private.settings(event_id,version) values(p_event,0) on conflict do nothing;
 select * into cfg from after_private.settings where event_id=p_event for update;
 if cfg.version<>p_version then raise exception 'after configuration changed';end if;
 update after_private.settings set name=trim(p_values->>'name'),message=p_values->>'message',
 address=nullif(trim(p_values->>'address'),''),location_url=location,gps_url=gps,
 latitude=nullif(p_values->>'latitude','')::double precision,longitude=nullif(p_values->>'longitude','')::double precision,
 visibility=p_values->>'visibility',release_at=nullif(p_values->>'release_at','')::timestamptz,version=version+1 where event_id=p_event;
 -- Scoped removal only changes this feature's grants; no guest/RSVP/session writes.
 delete from after_private.allowed_guests where event_id=p_event and not(guest_id=any(ids));
 insert into after_private.allowed_guests(event_id,guest_id) select p_event,id from unnest(ids) id on conflict do nothing;
 insert into public.audit_logs(event_id,actor,action,entity,metadata) values(p_event,auth.uid(),'AFTER_SETTINGS_SAVED','after_settings',jsonb_build_object('version',cfg.version+1,'visibility',p_values->>'visibility','selected_count',cardinality(ids)));
 return public.after_snapshot(p_event);
end $$;
revoke all on function public.after_save(uuid,integer,jsonb) from public,anon,service_role;
grant execute on function public.after_save(uuid,integer,jsonb) to authenticated;

-- Preserve the original activity contract and projection; add only authorized AFTER visits.
create or replace function public.record_guest_activity(p_event uuid,p_kind text,p_request uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare chosen public.guests; mode text; screen text;
begin
 if auth.uid() is null or public.event_role(p_event) is distinct from 'GUEST' then raise exception 'unauthorized';end if;
 if p_kind is null or p_kind not in ('PRESENTES','CONVITES','LOCAL','INFORMACOES','LOGOUT','AFTER') or p_request is null then raise exception 'invalid activity';end if;
 if p_kind='AFTER' then
  perform 1 from after_private.settings where event_id=p_event for share;
  if not after_private.allowed(p_event) then return jsonb_build_object('recorded',false);end if;
  select name into screen from after_private.settings where event_id=p_event;
 end if;
 select g.* into chosen from public.invitation_sessions s
 join public.guests g on g.event_id=s.event_id and g.id=s.profile_guest_id and g.invitation_id=s.invitation_id
 where s.event_id=p_event and s.user_id=auth.uid() and s.invitation_id=public.my_invitation(p_event);
 if chosen.id is null then return jsonb_build_object('recorded',false);end if;
 select activity_access_mode into mode from public.invitation_sessions where event_id=p_event and user_id=auth.uid();
 -- Serialize idempotence/rate checks per session, not the whole event.
 perform pg_advisory_xact_lock(hashtextextended('activity:'||p_event::text||auth.uid()::text,0));
 if exists(select 1 from public.audit_logs where event_id=p_event and actor=auth.uid() and entity='guest_activity' and metadata ? 'request_id' and metadata->>'request_id'=p_request::text) then return jsonb_build_object('recorded',true,'duplicate',true);end if;
 if (select count(*) from public.audit_logs where event_id=p_event and actor=auth.uid() and entity='guest_activity' and created_at>clock_timestamp()-interval '5 minutes')>=120 then return jsonb_build_object('recorded',false);end if;
 insert into public.audit_logs(event_id,actor,action,entity,entity_id,metadata)
 values(p_event,auth.uid(),p_kind,'guest_activity',chosen.id,jsonb_strip_nulls(jsonb_build_object(
 'kind',p_kind,'guest_id',chosen.id,'guest_name',chosen.name,'actor_guest_id',chosen.id,
 'actor_name',chosen.name,'actor_role','GUEST','access_mode',mode,'request_id',p_request,
 'device',guest_activity_private.request_device(),'screen_name',screen)));
 return jsonb_build_object('recorded',true);
end $$;
revoke all on function public.record_guest_activity(uuid,text,uuid) from public,anon;
grant execute on function public.record_guest_activity(uuid,text,uuid) to authenticated;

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
 g.id is not null as editable,c.info->>'screen_name' as screen_name
from changes c left join public.guests g on g.event_id=c.event_id and g.id=(c.info->>'guest_id')::uuid;

commit;
