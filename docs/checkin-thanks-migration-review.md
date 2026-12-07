# Revisão da migration de agradecimento

Arquivo: `20261207192400_checkin_thank_you_email.sql`. Tamanho: **20010 bytes**. SHA-256: `b7d380c715da60c3f78710079975bffc2cbfeb0de4f8bc7db2f5a582a70e589d`.

## Instalação

- Transação explícita; lock_timeout 3s, statement_timeout 30s, transaction_timeout 60s no PostgreSQL 17+.
- Duas novas tabelas privadas, RLS habilitada sem políticas públicas, privilégios diretos revogados de PUBLIC/anon/authenticated/service_role.
- Configuração inicial por evento: desativada, imagem vazia, conteúdo aprovado. Sem backfill de check-ins e sem jobs criados na instalação.
- Coluna booleana default false em notification_jobs (fast default PG17), CHECK somente para o novo tipo e índice parcial. Dados anteriores permanecem válidos.
- Contexto UNIQUE(event_id,guest_id) e chave idempotente persistente. Novos índices são sobre tipo/tabela novos, sem conflito com registros existentes.
- Trigger adicional AFTER INSERT OR DELETE de checkins; trigger original de auditoria e funções/RPCs de check-in permanecem intactos.
- Funções SECURITY DEFINER com search_path=pg_catalog e referências qualificadas. ADMIN exige auth.uid/event_role; worker exige privilégio service_role; funções privadas inacessíveis diretamente por clientes. Nenhum acesso CEREMONIALIST a contatos/configuração.
- Única função existente alterada: notification_private.claim_visible(uuid,uuid,integer), por substituição guardada de um marcador que deve existir exatamente uma vez. Acrescenta apenas `and not j.checkin_thanks`; predicados/assinatura/ACL anteriores são preservados. Não substitui app_mutate, admin_action, app_snapshot ou RLS existentes.
- Novo cron wedding-checkin-thanks, 30 segundos; wake-up condicionado, sem e-mail enquanto desativado. Nenhuma alteração de wedding-notifications, canais gerais, dez dias, Airbnb ou destinatários.

## Operações que podem causar alerta genérico

Não há DROP/TRUNCATE/DELETE de dados na instalação. REVOKE restringe exclusivamente objetos novos desta funcionalidade. CREATE OR REPLACE ocorre somente no corpo guardado que recompõe claim_visible.

INSERT/UPDATE no corpo das funções são operações futuras do fluxo autorizado: criação/claim/finalização do novo tipo de job, contexto próprio, configuração e auditoria append-only. DELETE é somente o evento observado pelo novo trigger; a migration não apaga check-ins. O script de teste contém remoção de constraints/bases **descartáveis**, não faz parte deste SQL.

Riscos residuais: espera curta de DDL em notification_jobs/checkins; timeout aborta integralmente a instalação. Admissão é uma fronteira: remoção depois de START pode coincidir com POST já encaminhado. Resultado externo indeterminado exige conferência manual, sem reenvio automático. Falha interna de criação da fila é registrada como incidente, preservando o check-in e sem enviar indiscriminadamente. Provider/entrega real só são confirmados em teste controlado posterior.

## SQL integral

```sql
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
DO $$begin if current_setting('server_version_num')::int>=170000 then perform set_config('transaction_timeout','60s',true);end if;end$$;
-- No historical check-in is backfilled. Configuration is disabled on installation.
create table notification_private.thanks_settings(
 event_id uuid primary key references public.events(id),enabled boolean not null default false,
 version integer not null default 1,subject text not null default 'Que alegria ter você aqui com a gente! 💙💍',
 body text not null default $approved$Olá, **{{nome}}!** 🥰

**O grande dia chegou e você está aqui!**

Depois de tantos meses de planejamento, preparativos e ansiedade, finalmente chegou o momento de celebrarmos o nosso amor ao lado das pessoas que fazem parte da nossa história.

Queremos agradecer por ter reservado um tempinho da sua vida para compartilhar conosco um dos dias mais especiais das nossas vidas.

Sua presença torna esse momento ainda mais bonito, feliz e inesquecível! 💙

Agora, aproveite cada instante! Sorria, dance, brinde, tire muitas fotos e divirta-se. Preparamos tudo com muito carinho para que você também guarde lindas lembranças deste dia.

**Afinal, o casamento é nosso, mas a festa é de todos nós!** 🥂

Que alegria poder celebrar esse novo capítulo da nossa história com você!

**Obrigado por fazer parte do nosso grande dia!**

Com todo o nosso amor e carinho,

**Felipe & Laís** 💍💙

*15 de dezembro de 2026 — Um dia para guardar para sempre na memória e no coração.*$approved$,image_url text not null default '',updated_at timestamptz not null default now()
);
alter table notification_private.thanks_settings enable row level security;
revoke all on notification_private.thanks_settings from public,anon,authenticated,service_role;
insert into notification_private.thanks_settings(event_id) select id from public.events;
alter table public.notification_jobs add column checkin_thanks boolean not null default false;
alter table public.notification_jobs add constraint thanks_email_only check(not checkin_thanks or (channel='EMAIL' and message_id is null and rule_id is null and ten_day_campaign_id is null));
create table notification_private.thanks_context(
 job_id uuid primary key,
 event_id uuid not null,guest_id uuid not null,checkin_id uuid not null,checkin_at timestamptz not null,
 name text not null,email text,subject text not null,body text not null,image_url text not null default '',
 payload_hash text,accepted_at timestamptz,cancelled boolean not null default false,reason text,
 foreign key(event_id,job_id) references public.notification_jobs(event_id,id) on delete cascade,
 foreign key(event_id,guest_id) references public.guests(event_id,id),unique(event_id,guest_id)
);
alter table notification_private.thanks_context enable row level security;
revoke all on notification_private.thanks_context from public,anon,authenticated,service_role;
create index thanks_pending on public.notification_jobs(next_attempt_at,id) where checkin_thanks and status in ('pending','failed','processing');

create function notification_private.invoke_thanks() returns void language plpgsql security definer set search_path=pg_catalog as $$
declare cfg record; secret text;
begin
 if not exists(select 1 from public.notification_jobs j join notification_private.thanks_context c on c.job_id=j.id join notification_private.thanks_settings s on s.event_id=c.event_id where s.enabled and not c.cancelled and (j.status='processing' or (j.status in ('pending','failed') and j.attempts<6 and j.next_attempt_at<=clock_timestamp()))) then return;end if;
 if to_regclass('notification_private.worker_config') is null then return;end if;
 select * into cfg from notification_private.worker_config where singleton;
 if not coalesce(cfg.enabled,false) or cfg.endpoint is null then return;end if;
 select decrypted_secret into secret from vault.decrypted_secrets where id=cfg.secret_id;
 if secret is null then return;end if;
 perform net.http_post(url:=cfg.endpoint,headers:=jsonb_build_object('Content-Type','application/json','x-worker-secret',secret),body:='{"checkin_thanks_tick":true}'::jsonb,timeout_milliseconds:=90000);
end$$;
revoke all on function notification_private.invoke_thanks() from public,anon,authenticated,service_role;

create function notification_private.queue_thanks() returns trigger language plpgsql security definer set search_path=pg_catalog set lock_timeout='1s' as $$
declare s notification_private.thanks_settings; ctx notification_private.thanks_context; j public.notification_jobs; g public.guests; ct public.guest_contacts; jid uuid; why text;
begin
 if tg_op='DELETE' then
  select * into ctx from notification_private.thanks_context where event_id=old.event_id and guest_id=old.guest_id for update;
  if found and ctx.checkin_id=old.id and ctx.accepted_at is null then
   update notification_private.thanks_context set cancelled=true,reason='Check-in removido' where job_id=ctx.job_id;
   update public.notification_jobs set status='skipped',locked_at=null,last_error='Check-in removido antes da admissão' where id=ctx.job_id and delivery_started_at is null and status in ('pending','failed','processing');
  end if;
  return old;
 end if;
 if auth.uid() is null or not coalesce(public.event_role(new.event_id) in ('ADMIN','CEREMONIALIST'),false) then return new;end if;
 select * into s from notification_private.thanks_settings where event_id=new.event_id for share;
 if not found or not s.enabled then return new;end if;
 select * into ctx from notification_private.thanks_context where event_id=new.event_id and guest_id=new.guest_id for update;
 if found then
  select * into j from public.notification_jobs where id=ctx.job_id for update;
  -- Rearm ONLY a cancellation that never crossed the provider admission boundary.
  if not ctx.cancelled or ctx.accepted_at is not null or j.delivery_started_at is not null or j.status='uncertain' then return new;end if;
  update notification_private.thanks_context set cancelled=false,reason=null,checkin_id=new.id,checkin_at=new.created_at where job_id=j.id;
  update public.notification_jobs set status='pending',locked_at=null,attempts=0,next_attempt_at=clock_timestamp(),last_error=null where id=j.id;
 else
  select * into g from public.guests where event_id=new.event_id and id=new.guest_id;
  select * into ct from public.guest_contacts where event_id=new.event_id and guest_id=new.guest_id;
  why=case when nullif(trim(ct.email),'') is null then 'E-mail não cadastrado' when trim(ct.email)!~'^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(trim(ct.email))>254 then 'E-mail inválido' when coalesce(ct.communications_revoked,false) then 'Comunicações revogadas' else null end;
  insert into public.notification_jobs(event_id,guest_id,channel,idempotency_key,checkin_thanks,status,last_error)
  values(new.event_id,new.guest_id,'EMAIL','checkin-thanks:'||new.event_id||':'||new.guest_id,true,case when why is null then 'pending' else 'skipped' end,why) returning id into jid;
  insert into notification_private.thanks_context(job_id,event_id,guest_id,checkin_id,checkin_at,name,email,subject,body,image_url,reason)
  values(jid,new.event_id,new.guest_id,new.id,new.created_at,g.name,lower(trim(ct.email)),s.subject,s.body,s.image_url,why);
  insert into public.audit_logs(event_id,actor,entity,entity_id,action,metadata) values(new.event_id,auth.uid(),'checkin_thanks',jid,'THANKS_QUEUED',jsonb_build_object('guest_id',new.guest_id,'guest_name',g.name,'reason',why));
 end if;
 -- pg_net only enqueues here; HTTP begins after COMMIT. Wake-up failure never undoes the outbox.
 begin perform notification_private.invoke_thanks();exception when others then null;end;
 return new;
exception when others then
 -- Check-in remains the priority. Expose a sanitized operational incident to ADMIN.
 begin insert into public.audit_logs(event_id,actor,entity,entity_id,action,metadata) values(coalesce(new.event_id,old.event_id),auth.uid(),'checkin_thanks',coalesce(new.id,old.id),'THANKS_QUEUE_ERROR',jsonb_build_object('guest_id',coalesce(new.guest_id,old.guest_id),'sqlstate',sqlstate));exception when others then null;end;
 if tg_op='DELETE' then return old;end if;return new;
end$$;
revoke all on function notification_private.queue_thanks() from public,anon,authenticated,service_role;
create trigger checkin_thanks_outbox after insert or delete on public.checkins for each row execute function notification_private.queue_thanks();

create function public.checkin_thanks_admin(p_event uuid,p_action text default 'READ',p_payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare s notification_private.thanks_settings; infra boolean:=false;
begin
 if auth.uid() is null or public.event_role(p_event) is distinct from 'ADMIN' then raise exception 'unauthorized';end if;
 insert into notification_private.thanks_settings(event_id) values(p_event) on conflict do nothing;
 if p_action='SAVE' then
  select * into s from notification_private.thanks_settings where event_id=p_event for update;
  if (p_payload->>'version')::integer is distinct from s.version then raise exception 'configuration changed';end if;
  if (p_payload->>'enabled')::boolean is null or length(trim(p_payload->>'subject')) not between 1 and 200 or p_payload->>'subject' ~ E'[\r\n{}]' or length(trim(p_payload->>'body')) not between 1 and 8000 or position('{{nome}}' in p_payload->>'body')=0 or replace(p_payload->>'body','{{nome}}','') ~ '[{}]' or p_payload->>'subject' is null or p_payload->>'body' is null then raise exception 'invalid content';end if;
  if coalesce(p_payload->>'image_url','')<>'' and (p_payload->>'image_url') !~ '^https://[a-z0-9]+[.]supabase[.]co/storage/v1/object/public/convites-assets/[^?#]+$' then raise exception 'invalid image';end if;
  update notification_private.thanks_settings set enabled=(p_payload->>'enabled')::boolean,subject=p_payload->>'subject',body=p_payload->>'body',image_url=coalesce(p_payload->>'image_url',''),version=version+1,updated_at=clock_timestamp() where event_id=p_event;
  insert into public.audit_logs(event_id,actor,entity,action,metadata) values(p_event,auth.uid(),'checkin_thanks','THANKS_CONFIG',jsonb_build_object('enabled',(p_payload->>'enabled')::boolean));
 elsif p_action<>'READ' then raise exception 'invalid action';end if;
 select * into s from notification_private.thanks_settings where event_id=p_event;
 if to_regclass('notification_private.worker_config') is not null then select coalesce(enabled and endpoint is not null,false) into infra from notification_private.worker_config where singleton;end if;
 return to_jsonb(s)||jsonb_build_object('worker_ready',infra,'checkins',(select count(*) from public.checkins where event_id=p_event),
 'queue_errors',(select count(*) from public.audit_logs where event_id=p_event and entity='checkin_thanks' and action='THANKS_QUEUE_ERROR'),
 'results',(select coalesce(jsonb_agg(x order by x.requested_at desc,x.id),'[]') from (select j.id,c.guest_id,c.name,c.email,c.checkin_at,j.created_at requested_at,(select max(d.created_at) from public.delivery_attempts d where d.job_id=j.id) processed_at,j.status,j.attempts,coalesce(c.reason,j.last_error) reason,c.cancelled,c.accepted_at,(select d.provider_id from public.delivery_attempts d where d.job_id=j.id and d.provider_id is not null order by d.created_at desc limit 1) provider_id from public.notification_jobs j join notification_private.thanks_context c on c.job_id=j.id where j.event_id=p_event) x),
 'counts',(select coalesce(jsonb_object_agg(status,n),'{}') from (select j.status,count(*) n from public.notification_jobs j where j.event_id=p_event and j.checkin_thanks group by j.status) x));
end$$;
revoke all on function public.checkin_thanks_admin(uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.checkin_thanks_admin(uuid,text,jsonb) to authenticated;

create function public.checkin_thanks_work(p_action text,p_event uuid default null,p_job uuid default null,p_attempt integer default null,p_lease timestamptz default null,p_payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path=pg_catalog set lock_timeout='3s' as $$
declare j public.notification_jobs; ctx notification_private.thanks_context; s notification_private.thanks_settings; adm timestamptz; valid boolean; gid uuid; result jsonb;
begin
 if p_action='CLAIM' then
  update public.notification_jobs set status='uncertain',locked_at=null,last_error='Resultado indeterminado; não reenviar' where checkin_thanks and status='processing' and delivery_started_at is not null and locked_at<clock_timestamp()-interval '2 minutes';
  with candidates as(select q.id from public.notification_jobs q join notification_private.thanks_settings cfg on cfg.event_id=q.event_id join notification_private.thanks_context c on c.job_id=q.id where q.checkin_thanks and cfg.enabled and not c.cancelled and c.accepted_at is null and q.delivery_started_at is null and q.attempts<6 and ((q.status in ('pending','failed') and q.next_attempt_at<=clock_timestamp()) or(q.status='processing' and q.locked_at<clock_timestamp()-interval '2 minutes')) order by q.created_at,q.id for update of q skip locked limit 10), claimed as(update public.notification_jobs q set status='processing',attempts=q.attempts+1,locked_at=clock_timestamp() from candidates where q.id=candidates.id returning q.*) select coalesce(jsonb_agg(to_jsonb(claimed)),'[]') into result from claimed;
  return result;
 end if;
 if p_action='CONFIG' then
  if not exists(select 1 from public.user_roles where event_id=p_event and user_id=(p_payload->>'actor')::uuid and role='ADMIN') then raise exception 'unauthorized';end if;
  return (select to_jsonb(cfg) from notification_private.thanks_settings cfg where event_id=p_event);
 end if;
 if p_action='TEST_RESERVE' then
  if not exists(select 1 from public.user_roles where event_id=p_event and user_id=(p_payload->>'actor')::uuid and role='ADMIN') then raise exception 'unauthorized';end if;
  perform pg_advisory_xact_lock(hashtextextended('thanks-test:'||p_event,0));
  if exists(select 1 from public.audit_logs where event_id=p_event and entity='thanks_test' and entity_id=(p_payload->>'request')::uuid) then return jsonb_build_object('reserved',false);end if;
  if (select count(*) from public.audit_logs where event_id=p_event and entity='thanks_test' and created_at>clock_timestamp()-interval '1 hour')>=5 then raise exception 'test rate limit';end if;
  insert into public.audit_logs(event_id,actor,entity,entity_id,action) values(p_event,(p_payload->>'actor')::uuid,'thanks_test',(p_payload->>'request')::uuid,'THANKS_TEST_RESERVED');
  return jsonb_build_object('reserved',true);
 end if;
 select guest_id into gid from public.notification_jobs where id=p_job and event_id=p_event and checkin_thanks;
 if gid is null then return jsonb_build_object('ready',false);end if;
 -- Same order as registration/reversal: guest -> configuration -> context -> job.
 perform 1 from public.guests where id=gid and event_id=p_event for update;
 select * into s from notification_private.thanks_settings where event_id=p_event for share;
 select * into ctx from notification_private.thanks_context where job_id=p_job for update;
 select * into j from public.notification_jobs where id=p_job for update;
 if j.status<>'processing' or j.attempts is distinct from p_attempt or j.locked_at is distinct from p_lease or p_lease is null or p_lease<clock_timestamp()-interval '2 minutes' then return jsonb_build_object('ready',false);end if;
 if p_action='FINISH' then
  if j.delivery_started_at is distinct from nullif(p_payload->>'admission','')::timestamptz then return jsonb_build_object('ready',false);end if;
  if p_payload->>'status' not in ('sent','failed','uncertain','retry') then raise exception 'invalid result';end if;
  update public.notification_jobs set status=case when p_payload->>'status'='retry' then 'failed' else p_payload->>'status' end,attempts=case when p_payload->>'status'='failed' then 6 else attempts end,locked_at=null,delivery_started_at=case when p_payload->>'status'='uncertain' then delivery_started_at else null end,last_error=p_payload->>'reason',next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,5*(2^least(j.attempts,6))::int)) where id=j.id;
  update notification_private.thanks_context set accepted_at=case when p_payload->>'status'='sent' then clock_timestamp() else accepted_at end,reason=p_payload->>'reason' where job_id=j.id;
  insert into public.delivery_attempts(event_id,job_id,status,provider,provider_id,error) values(p_event,j.id,p_payload->>'status','resend',p_payload->>'provider_id',p_payload->>'reason');
  insert into public.audit_logs(event_id,entity,entity_id,action,metadata) values(p_event,'checkin_thanks',j.id,'THANKS_'||upper(p_payload->>'status'),jsonb_build_object('guest_id',gid,'guest_name',ctx.name));
  return jsonb_build_object('ready',true);
 end if;
 if j.delivery_started_at is not null then return jsonb_build_object('ready',false);end if;
 valid=ctx.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and exists(select 1 from public.checkins where event_id=p_event and guest_id=gid and id=ctx.checkin_id) and not ctx.cancelled and ctx.accepted_at is null;
 if valid is not true then update public.notification_jobs set status='skipped',locked_at=null,last_error='Check-in removido' where id=j.id;return jsonb_build_object('ready',false);end if;
 if not s.enabled then update public.notification_jobs set status='pending',locked_at=null,next_attempt_at=clock_timestamp()+interval '30 seconds' where id=j.id;return jsonb_build_object('ready',false);end if;
 if not exists(select 1 from public.guest_contacts where event_id=p_event and guest_id=gid and not coalesce(communications_revoked,false) and lower(trim(email))=ctx.email) then
  update public.notification_jobs set status='skipped',locked_at=null,last_error='Contato alterado ou comunicações revogadas' where id=j.id;
  update notification_private.thanks_context set reason='Contato alterado ou comunicações revogadas' where job_id=j.id;
  return jsonb_build_object('ready',false);
 end if;
 if p_action='PEEK' then return to_jsonb(ctx)||jsonb_build_object('ready',true);end if;
 if p_action='START' then
  if p_payload->>'hash' is null or p_payload->>'hash' !~ '^[a-f0-9]{64}$' or (ctx.payload_hash is not null and ctx.payload_hash<>p_payload->>'hash') then raise exception 'payload changed';end if;
  update notification_private.thanks_context set payload_hash=p_payload->>'hash' where job_id=j.id;
  update public.notification_jobs set delivery_started_at=clock_timestamp() where id=j.id returning delivery_started_at into adm;
  return jsonb_build_object('ready',true,'admission',adm);
 end if;
 raise exception 'invalid worker action';
end$$;
revoke all on function public.checkin_thanks_work(text,uuid,uuid,integer,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.checkin_thanks_work(text,uuid,uuid,integer,timestamptz,jsonb) to service_role;
-- Isolate transactional jobs from the original dispatcher, without altering its other predicates.
DO $$declare original text; marker text:='and j.delivery_started_at is null and j.attempts<6';begin
 select pg_get_functiondef('notification_private.claim_visible(uuid,uuid,integer)'::regprocedure) into original;
 if length(original)-length(replace(original,marker,''))<>length(marker) then raise exception 'unexpected claim definition';end if;
 execute replace(original,marker,marker||' and not j.checkin_thanks');
end$$;
-- Dedicated 30-second recovery wake-up, no change to wedding-notifications or channels.
DO $$begin if exists(select 1 from pg_extension where extname='pg_cron') then perform cron.schedule('wedding-checkin-thanks','30 seconds','select notification_private.invoke_thanks();');end if;end$$;
notify pgrst,'reload schema';
commit;
```

## Verificação gerenciada em produção

Aplicada em 07/12/2026 como versão oficial `20261207192400`; o nome local foi alinhado ao timestamp atribuído pelo mecanismo gerenciado, sem alteração de conteúdo. O SHA-256 do único statement registrado no histórico é exatamente o SHA-256 acima.

Após a instalação: configuração desativada, imagem vazia, zero contextos/jobs novos; 854 jobs e 3.311 registros de auditoria anteriores preservados. Hashes de convidados, RSVP, check-ins, QR, papéis, After, políticas e das três RPCs de check-in ficaram idênticos. Cron original permanece ativo a cada cinco minutos, cron dedicado ativo a cada 30 segundos; canais gerais de E-mail/Push e campanha de dez dias permanecem desativados. Nenhum envio ou check-in real foi executado.

Advisors: dois avisos informativos adicionais de RLS sem políticas nas tabelas privadas (bloqueio deliberado de acesso direto) e alerta genérico de RPC SECURITY DEFINER executável por authenticated. A RPC administrativa exige auth.uid e ADMIN no mesmo evento; anon é bloqueado, CEREMONIALIST/GUEST são recusados e o worker é exclusivo de service_role. Nenhuma permissão existente foi ampliada. Os demais avisos são anteriores.
