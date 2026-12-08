begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $$begin
 if current_setting('server_version_num')::int>=170000 then
  perform set_config('transaction_timeout','60s',true);
 end if;
end$$;
-- Atomically separate active registrations from immutable communication identities.
-- No guest, check-in, job, attempt, message, campaign or audit row is deleted here.
lock table public.guests,public.notification_jobs,public.messages in share row exclusive mode;
create table notification_private.guest_history (
 event_id uuid not null references public.events(id),
 guest_id uuid not null,
 name text not null,
 deleted_at timestamptz,
 primary key(event_id,guest_id)
);
alter table notification_private.guest_history enable row level security;
revoke all on notification_private.guest_history from public,anon,authenticated,service_role;
insert into notification_private.guest_history(event_id,guest_id,name)
 select event_id,id,name from public.guests;

-- Replace only the four guest FKs. Keep their columns/identifiers, NOT NULL,
-- uniqueness, rows, and all job -> attempt/context relationships unchanged.
-- These identities outlive the active guest; none are exposed as active guests.
alter table public.notification_jobs drop constraint notification_jobs_event_id_guest_id_fkey;
alter table public.notification_jobs add constraint notification_jobs_event_id_guest_id_fkey
 foreign key(event_id,guest_id) references notification_private.guest_history(event_id,guest_id);
alter table notification_private.thanks_context drop constraint thanks_context_event_id_guest_id_fkey;
alter table notification_private.thanks_context add constraint thanks_context_event_id_guest_id_fkey
 foreign key(event_id,guest_id) references notification_private.guest_history(event_id,guest_id);
alter table public.messages drop constraint messages_event_id_sender_guest_id_fkey;
alter table public.messages add constraint messages_event_id_sender_guest_id_fkey
 foreign key(event_id,sender_guest_id) references notification_private.guest_history(event_id,guest_id);
alter table public.messages drop constraint messages_event_id_recipient_guest_id_fkey;
alter table public.messages add constraint messages_event_id_recipient_guest_id_fkey
 foreign key(event_id,recipient_guest_id) references notification_private.guest_history(event_id,guest_id);

create function notification_private.sync_guest_history() returns trigger
 language plpgsql security definer set search_path=pg_catalog as $$
begin
 insert into notification_private.guest_history(event_id,guest_id,name)
 values(new.event_id,new.id,new.name)
 on conflict(event_id,guest_id) do update set name=excluded.name
 where notification_private.guest_history.deleted_at is null;
 -- Never recycle an archived UUID into a new active identity.
 if exists(select 1 from notification_private.guest_history where event_id=new.event_id and guest_id=new.id and deleted_at is not null) then
  raise exception 'guest identity already archived' using errcode='23514';
 end if;
 return new;
end$$;
revoke all on function notification_private.sync_guest_history() from public,anon,authenticated,service_role;
create or replace trigger guest_history_identity after insert or update of name on public.guests
 for each row execute function notification_private.sync_guest_history();

create function notification_private.detach_guest_communications() returns trigger
 language plpgsql security definer set search_path=pg_catalog set lock_timeout='3s' as $$
declare stopped integer;
begin
 -- The caller already owns the deleting guest row. Follow the worker's order:
 -- guest -> thanks configuration -> context -> jobs. Do not call any provider.
 perform 1 from notification_private.thanks_settings where event_id=old.event_id for share;
 perform 1 from notification_private.thanks_context
 where event_id=old.event_id and guest_id=old.id for update;
 perform id from public.notification_jobs where event_id=old.event_id and guest_id=old.id
 order by id for update;
 update notification_private.guest_history set name=old.name,deleted_at=clock_timestamp()
 where event_id=old.event_id and guest_id=old.id;
 update notification_private.thanks_context c set cancelled=true,reason='Convidado excluído'
 from public.notification_jobs j where c.job_id=j.id and c.event_id=old.event_id and c.guest_id=old.id
 and c.accepted_at is null and j.delivery_started_at is null;
 update public.notification_jobs set status='skipped',locked_at=null,last_error='Convidado excluído'
 where event_id=old.event_id and guest_id=old.id and delivery_started_at is null
 and status in ('pending','failed','processing');
 get diagnostics stopped=row_count;
 -- Admitted/uncertain/sent jobs and their leases remain intact. FINISH can still
 -- persist the provider ID after deletion; a missing active guest prevents START.
 insert into public.audit_logs(event_id,actor,entity,entity_id,action,metadata)
 values(old.event_id,auth.uid(),'guests',old.id,'GUEST_COMMUNICATIONS_DETACHED',
 jsonb_build_object('guest_name',old.name,'cancelled_jobs',stopped));
 return old;
end$$;
revoke all on function notification_private.detach_guest_communications() from public,anon,authenticated,service_role;
create or replace trigger guest_communications_detach before delete on public.guests
 for each row execute function notification_private.detach_guest_communications();

-- History FKs must not allow fresh jobs/messages addressed to removed guests.
-- Key-share locks serialize insertion with deletion without retaining devices,
-- tokens or contacts. Existing historical rows are not modified.
create function notification_private.require_active_communication_guest() returns trigger
 language plpgsql security definer set search_path=pg_catalog as $$
declare ids uuid[]; gid uuid;
begin
 if tg_table_name='notification_jobs' then ids=array[new.guest_id];
 else ids=array[new.sender_guest_id,new.recipient_guest_id];end if;
 for gid in select distinct x from unnest(ids) x where x is not null order by x loop
  perform 1 from public.guests where event_id=new.event_id and id=gid for key share;
  if not found then raise exception 'active communication guest required' using errcode='23503';end if;
 end loop;
 return new;
end$$;
revoke all on function notification_private.require_active_communication_guest() from public,anon,authenticated,service_role;
create or replace trigger notification_job_active_guest before insert or update of guest_id,event_id on public.notification_jobs
 for each row execute function notification_private.require_active_communication_guest();
create or replace trigger message_active_guest before insert or update of sender_guest_id,recipient_guest_id,event_id on public.messages
 for each row execute function notification_private.require_active_communication_guest();
notify pgrst,'reload schema';
commit;
