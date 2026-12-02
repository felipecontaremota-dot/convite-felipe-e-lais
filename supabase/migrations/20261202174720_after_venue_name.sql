begin;
set local lock_timeout='3s';
set local statement_timeout='30s';

-- Independent location-card title. All previously stored columns remain unchanged.
alter table after_private.settings add column venue_name text not null
 default 'AnaLu Eventos e Decorações'
 check(length(trim(venue_name)) between 1 and 120);

-- Preserve signatures, authorization, version checks and existing function ACLs.
create or replace function public.after_snapshot(p_event uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare cfg after_private.settings; result jsonb;begin
 if auth.uid() is null then return null;end if;
 -- Keep permission and content reads on the same configuration version.
 select * into cfg from after_private.settings where event_id=p_event for share;
 if not after_private.allowed(p_event) then return null;end if;
 if cfg.event_id is null then
  if public.event_role(p_event)<>'ADMIN' then return null;end if;
  return jsonb_build_object('name','Airbnb','venue_name','AnaLu Eventos e Decorações','message','','address',null,'location_url',null,'gps_url',null,'latitude',null,'longitude',null,'version',0,
   'management',jsonb_build_object('visibility','ADMINS','release_at',null,'guest_ids','[]'::jsonb));
 end if;
 result=jsonb_build_object('name',cfg.name,'venue_name',cfg.venue_name,'message',cfg.message,'address',cfg.address,'location_url',cfg.location_url,'gps_url',cfg.gps_url,'latitude',cfg.latitude,'longitude',cfg.longitude,'version',cfg.version);
 if public.event_role(p_event)='ADMIN' then
  result=result||jsonb_build_object('management',jsonb_build_object('visibility',cfg.visibility,'release_at',cfg.release_at,
   'guest_ids',(select coalesce(jsonb_agg(guest_id order by guest_id),'[]') from after_private.allowed_guests where event_id=p_event)));
 end if;
 return result;
end $$;

create or replace function public.after_save(p_event uuid,p_version integer,p_values jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare cfg after_private.settings; ids uuid[]; location text; gps text;begin
 if auth.uid() is null or public.event_role(p_event) is distinct from 'ADMIN' then raise exception 'unauthorized';end if;
 if p_version is null or jsonb_typeof(p_values->'guest_ids') is distinct from 'array' or length(trim(p_values->>'name')) not between 1 and 32
 or p_values->>'name' is null or p_values->>'message' is null or length(p_values->>'message')>4000
 or p_values->>'visibility' is null or p_values->>'visibility' not in ('ADMINS','SELECTED','CONFIRMED','ALL') then raise exception 'invalid after configuration';end if;
 if p_values ? 'venue_name' and (jsonb_typeof(p_values->'venue_name') is distinct from 'string' or length(trim(p_values->>'venue_name')) not between 1 and 120) then raise exception 'invalid after venue name';end if;
 location=nullif(trim(p_values->>'location_url'),'');gps=nullif(trim(p_values->>'gps_url'),'');
 if not after_private.safe_url(location) or not after_private.safe_url(gps) then raise exception 'invalid after URL';end if;
 select coalesce(array_agg(distinct value::uuid),'{}') into ids from jsonb_array_elements_text(p_values->'guest_ids');
 if exists(select 1 from unnest(ids) id where not exists(select 1 from public.guests g where g.id=id and g.event_id=p_event)) then raise exception 'invalid after guest';end if;
 insert into after_private.settings(event_id,version) values(p_event,0) on conflict do nothing;
 select * into cfg from after_private.settings where event_id=p_event for update;
 if cfg.version<>p_version then raise exception 'after configuration changed';end if;
 update after_private.settings set name=trim(p_values->>'name'),venue_name=case when p_values ? 'venue_name' then trim(p_values->>'venue_name') else cfg.venue_name end,message=p_values->>'message',
 address=nullif(trim(p_values->>'address'),''),location_url=location,gps_url=gps,
 latitude=nullif(p_values->>'latitude','')::double precision,longitude=nullif(p_values->>'longitude','')::double precision,
 visibility=p_values->>'visibility',release_at=nullif(p_values->>'release_at','')::timestamptz,version=version+1 where event_id=p_event;
 -- Scoped removal only changes this feature's grants; no guest/RSVP/session writes.
 delete from after_private.allowed_guests where event_id=p_event and not(guest_id=any(ids));
 insert into after_private.allowed_guests(event_id,guest_id) select p_event,id from unnest(ids) id on conflict do nothing;
 insert into public.audit_logs(event_id,actor,action,entity,metadata) values(p_event,auth.uid(),'AFTER_SETTINGS_SAVED','after_settings',jsonb_build_object('version',cfg.version+1,'visibility',p_values->>'visibility','selected_count',cardinality(ids)));
 return public.after_snapshot(p_event);
end $$;

commit;
