/** Instalación operacional separada del ledger y del deploy web. Sin LOGIN, owner fijado por el operador y gate cerrado. */
export function outlookJobsPlan(): string {
  return `
create role saldo_mail_worker nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
grant usage on schema mail_api to saldo_mail_worker;
create table mail_api.worker_configuration (
 singleton boolean primary key default true check(singleton),
 owner_id uuid not null unique references public.owners,
 enabled boolean not null default false,
 reader_version text not null check(reader_version ~ '^[a-f0-9]{64}$'),
 approved_sources jsonb not null default '[]' check(jsonb_typeof(approved_sources)='array' and jsonb_array_length(approved_sources)<=20)
);
create table mail_api.jobs (
 owner_id uuid primary key references public.owners,
 folder_id text not null check(folder_id not in ('.','..') and length(folder_id) between 1 and 1024 and folder_id ~ '^[A-Za-z0-9_+=/.-]+$'),
 period_from timestamptz not null, period_to timestamptz not null check(period_to>period_from),
 live_from timestamptz not null default clock_timestamp(),
 phase text not null default 'history' check(phase in ('history','delta')),
 next_page text check(length(next_page)<=16000), cursor text check(length(cursor)<=16000),
 lease uuid, leased_until timestamptz, leased_reader_version text,
 next_due timestamptz not null default clock_timestamp(),
 detected bigint not null default 0 check(detected>=0),
 last_synced_at timestamptz,
 error text check(error in ('unauthorized','unavailable'))
);
revoke all on mail_api.worker_configuration,mail_api.jobs from public,anon,authenticated,service_role,saldo_mail_web,saldo_mail_worker;
alter table mail_api.worker_configuration enable row level security;
alter table mail_api.worker_configuration force row level security;
alter table mail_api.jobs enable row level security;
alter table mail_api.jobs force row level security;
create policy config_admin on mail_api.worker_configuration to current_user using(true) with check(true);
create policy jobs_admin on mail_api.jobs to current_user using(true) with check(true);
create policy config_custody on mail_api.worker_configuration for select to saldo_mail_custodian using(true);
create policy jobs_custody on mail_api.jobs to saldo_mail_custodian using(true) with check(true);
grant select on mail_api.worker_configuration to saldo_mail_custodian;
grant select,insert,update,delete on mail_api.jobs to saldo_mail_custodian;

create function mail_api.instant(value timestamptz) returns text language sql stable strict set search_path='' as $instant$
 select to_char(value at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$instant$;
revoke all on function mail_api.instant(timestamptz) from public,anon,authenticated,service_role,saldo_mail_web,saldo_mail_worker;
grant execute on function mail_api.instant(timestamptz) to saldo_mail_custodian;

-- El background no suplanta una sesión ni cambia la identidad financiera. Devuelve solo el propietario administrativo activo.
create function mail_api.worker_identity() returns uuid language sql stable security definer set search_path='' as $id$
 select c.owner_id from mail_api.worker_configuration c
 where c.singleton and c.enabled and exists (
  select from private.identity_links l join auth.users u on u.id::text=l.subject
  where l.owner_id=c.owner_id and l.revoked_at is null and u.email_confirmed_at is not null
   and (u.banned_until is null or u.banned_until<now())
   and exists(select from auth.mfa_factors f where f.user_id=u.id and f.status='verified')
 )
$id$;
revoke all on function mail_api.worker_identity() from public,anon,authenticated,service_role,saldo_mail_web,saldo_mail_worker;
grant execute on function mail_api.worker_identity() to saldo_mail_custodian;
create policy detected_mail_read on public.detected_imports for select to saldo_mail_custodian using(owner_id=(select mail_api.worker_identity()));
create policy detected_mail_insert on public.detected_imports for insert to saldo_mail_custodian with check(owner_id=(select mail_api.worker_identity()));
grant select,insert on public.detected_imports to saldo_mail_custodian;

create function mail_api.jobs(proof jsonb,operation text,input jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $web$
declare owner uuid; configured uuid; available boolean; job mail_api.jobs;
begin
 owner:=mail_api.owner(proof);
 select owner_id,enabled into configured,available from mail_api.worker_configuration where singleton;
 if configured is distinct from owner then raise exception 'Mail source not configured'; end if;
 perform pg_advisory_xact_lock(hashtextextended(owner::text,92613));
 if jsonb_typeof(input) is distinct from 'object' then raise exception 'Invalid mail request'; end if;
 if operation='configure' then
  if input-array['folder','from','to']<>'{}'::jsonb
   or input->>'folder' in ('.','..')
   or (coalesce(input->>'folder','') !~ '^[A-Za-z0-9_+=/.-]+$' or length(input->>'folder')>1024)
   or coalesce(input->>'from','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
   or coalesce(input->>'to','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
   or (input->>'from')::timestamptz < '1990-01-01'::timestamptz
   or (input->>'to')::timestamptz>clock_timestamp()+interval '1 minute'
   or (input->>'to')::timestamptz<=(input->>'from')::timestamptz
   or not exists(select from mail_api.authorizations where owner_id=owner)
   or exists(select from mail_api.pending where owner_id=owner)
  then raise exception 'Invalid mail source'; end if;
  insert into mail_api.jobs(owner_id,folder_id,period_from,period_to)
   values(owner,input->>'folder',(input->>'from')::timestamptz,(input->>'to')::timestamptz)
  on conflict(owner_id) do update set folder_id=excluded.folder_id,period_from=excluded.period_from,period_to=excluded.period_to,
   live_from=clock_timestamp(),phase='history',next_page=null,cursor=null,lease=null,leased_until=null,leased_reader_version=null,
   next_due=clock_timestamp(),last_synced_at=null,error=null;
 elsif operation='sync' then
  if exists(select from mail_api.jobs where owner_id=owner and error='unauthorized') then raise exception 'Mail authorization required'; end if;
  if input<>'{}'::jsonb then raise exception 'Invalid mail request'; end if;
  update mail_api.jobs set next_due=clock_timestamp() where owner_id=owner;
 elsif operation='status' then
  if input<>'{}'::jsonb then raise exception 'Invalid mail request'; end if;
 else raise exception 'Invalid mail operation'; end if;
 select * into job from mail_api.jobs where owner_id=owner;
 if job.owner_id is null then return jsonb_build_object('enabled',available,'job',null); end if;
 return jsonb_build_object('enabled',available,'job',jsonb_build_object('folder',job.folder_id,'from',mail_api.instant(job.period_from),'to',mail_api.instant(job.period_to),
  'phase',job.phase,'running',job.lease is not null and job.leased_until>now(),
  'detected',job.detected::text,'lastSyncedAt',mail_api.instant(job.last_synced_at),'error',job.error));
end $web$;
revoke all on function mail_api.jobs(jsonb,text,jsonb) from public,anon,authenticated,service_role,saldo_mail_worker;
grant execute on function mail_api.jobs(jsonb,text,jsonb) to saldo_mail_web;

create function mail_api.work(operation text,input jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $worker$
declare owner uuid; job mail_api.jobs; configuration mail_api.worker_configuration; saved_grant mail_api.authorizations;
 item jsonb; checkpoint jsonb; amount integer; inserted integer:=0; fresh_lease uuid;
begin
 owner:=mail_api.worker_identity();
 if owner is null then
  if operation='claim' then return null; end if;
  raise exception 'Inactive mail source';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(owner::text,92613));
 select * into saved_grant from mail_api.authorizations where owner_id=owner;
 if saved_grant.owner_id is null or exists(select from mail_api.pending where owner_id=owner) then
  if operation='claim' then return null; end if;
  raise exception 'Disconnected mail source';
 end if;
 select * into configuration from mail_api.worker_configuration where singleton;
 select * into job from mail_api.jobs where owner_id=owner for update;
 if jsonb_typeof(input) is distinct from 'object' or octet_length(input::text)>4194304 then raise exception 'Invalid worker request'; end if;
 if operation='claim' then
  if input<>'{}'::jsonb then raise exception 'Invalid worker request'; end if;
  if job.owner_id is null or job.next_due>clock_timestamp() or (job.lease is not null and job.leased_until>clock_timestamp()) then return null; end if;
  fresh_lease:=gen_random_uuid();
  update mail_api.jobs set lease=fresh_lease,leased_until=clock_timestamp()+interval '4 minutes',leased_reader_version=configuration.reader_version,error=null where owner_id=owner;
  return jsonb_build_object('lease',fresh_lease,'folder',job.folder_id,'period',jsonb_build_object('from',mail_api.instant(job.period_from),'to',mail_api.instant(job.period_to)),
   'liveFrom',mail_api.instant(job.live_from),'checkpoint',jsonb_build_object('phase',job.phase,'page',job.next_page,'cursor',job.cursor),
   'readerVersion',configuration.reader_version,'approvedSources',configuration.approved_sources);
 end if;
 if job.leased_reader_version is distinct from configuration.reader_version or job.owner_id is null or job.lease is null or job.lease::text is distinct from input->>'lease' or job.leased_until<=clock_timestamp()
 then raise exception 'Expired mail lease'; end if;
 if operation='grant' then
  if input-array['lease']<>'{}'::jsonb then raise exception 'Invalid worker request'; end if;
  return (select decrypted_secret::jsonb from vault.decrypted_secrets where id=saved_grant.secret_id);
 elsif operation='rotate' then
  item:=input->'grant';
  if input-array['lease','grant']<>'{}'::jsonb or jsonb_typeof(item) is distinct from 'object'
   or item-array['accessToken','refreshToken','expiresAt']<>'{}'::jsonb
   or coalesce(jsonb_typeof(item->'accessToken'),'')<>'string' or length(item->>'accessToken') not between 1 and 32768
   or coalesce(jsonb_typeof(item->'refreshToken'),'')<>'string' or length(item->>'refreshToken') not between 1 and 16384
   or coalesce(jsonb_typeof(item->'expiresAt'),'')<>'number'
   or coalesce(item->>'expiresAt','') !~ '^[0-9]{13}$'
   or (item->>'expiresAt')::bigint not between extract(epoch from clock_timestamp())*1000 and extract(epoch from clock_timestamp())*1000+86400000
  then raise exception 'Invalid worker authorization'; end if;
  perform vault.update_secret(saved_grant.secret_id,item::text);
  return '{}'::jsonb;
 elsif operation='known' then
  if input-array['lease','keys']<>'{}'::jsonb or jsonb_typeof(input->'keys') is distinct from 'array' or jsonb_array_length(input->'keys')>100
   or exists(select from jsonb_array_elements_text(input->'keys') k where k !~ '^[a-f0-9]{64}$')
  then raise exception 'Invalid worker request'; end if;
  return (select coalesce(jsonb_agg(d.source_key),'[]'::jsonb) from public.detected_imports d
   where d.owner_id=owner and d.provider='outlook' and d.reader_version=configuration.reader_version
   and d.source_key in(select jsonb_array_elements_text(input->'keys')));
 elsif operation='commit' then
  checkpoint:=input->'checkpoint';
  if input-array['lease','rows','checkpoint','reset']<>'{}'::jsonb
   or jsonb_typeof(input->'rows') is distinct from 'array' or jsonb_array_length(input->'rows')>100
   or jsonb_typeof(input->'reset') is distinct from 'boolean'
   or jsonb_typeof(checkpoint) is distinct from 'object' or checkpoint-array['phase','page','cursor']<>'{}'::jsonb
   or coalesce(checkpoint->>'phase','') not in ('history','delta')
   or not(checkpoint?'page') or not(checkpoint?'cursor')
   or (checkpoint->>'page') is not null and length(checkpoint->>'page')>16000
   or (checkpoint->>'cursor') is not null and length(checkpoint->>'cursor')>16000
   or ((input->>'reset')::boolean and (job.phase<>'delta' or checkpoint->>'phase'<>'history' or checkpoint->>'page' is not null or checkpoint->>'cursor' is not null or jsonb_array_length(input->'rows')<>0))
   or (not (input->>'reset')::boolean and job.phase='delta' and checkpoint->>'phase'<>'delta')
  then raise exception 'Invalid worker checkpoint'; end if;
  for item in select value from jsonb_array_elements(input->'rows') loop
   if item-array['provider','sourceKey','reference','name','receivedAt','kind','request']<>'{}'::jsonb
    or item->>'provider' is distinct from 'outlook' then raise exception 'Invalid worker detection'; end if;
   insert into public.detected_imports(owner_id,provider,source_key,reader_version,reference,name,received_at,kind,request)
    values(owner,'outlook',item->>'sourceKey',configuration.reader_version,item->>'reference',item->>'name',
      (item->>'receivedAt')::timestamptz,item->>'kind',nullif(item->'request','null'::jsonb))
    on conflict(owner_id,provider,source_key,reader_version) do nothing;
   get diagnostics amount=row_count; inserted:=inserted+amount;
  end loop;
  update mail_api.jobs set phase=checkpoint->>'phase',next_page=checkpoint->>'page',cursor=checkpoint->>'cursor',detected=detected+inserted,
   last_synced_at=case when checkpoint->>'phase'='delta' and checkpoint->>'page' is null and checkpoint->>'cursor' is not null then clock_timestamp() else last_synced_at end
  where owner_id=owner;
  return '{}'::jsonb;
 elsif operation='release' then
  if input-array['lease']<>'{}'::jsonb then raise exception 'Invalid worker request'; end if;
  update mail_api.jobs set lease=null,leased_until=null,leased_reader_version=null,
   next_due=clock_timestamp()+case when phase='delta' and next_page is null and cursor is not null then interval '30 minutes' else interval '1 minute' end
  where owner_id=owner;
  return '{}'::jsonb;
 elsif operation='fail' then
  if input-array['lease','reason']<>'{}'::jsonb or coalesce(input->>'reason','') not in ('unauthorized','unavailable') then raise exception 'Invalid worker request'; end if;
  update mail_api.jobs set lease=null,leased_until=null,leased_reader_version=null,error=input->>'reason',next_due=case when input->>'reason'='unauthorized' then 'infinity'::timestamptz else clock_timestamp()+interval '5 minutes' end where owner_id=owner;
  return '{}'::jsonb;
 end if;
 raise exception 'Invalid worker operation';
end $worker$;
revoke all on function mail_api.work(text,jsonb) from public,anon,authenticated,service_role,saldo_mail_web;
grant execute on function mail_api.work(text,jsonb) to saldo_mail_worker;
grant create on schema mail_api to saldo_mail_custodian;
alter function mail_api.jobs(jsonb,text,jsonb) owner to saldo_mail_custodian;
alter function mail_api.work(text,jsonb) owner to saldo_mail_custodian;
revoke create on schema mail_api from saldo_mail_custodian;
-- Reautorizar exige volver a elegir carpeta y periodo. Rotar refresh no cambia pending/authorizations ni pierde progreso.
create function mail_api.invalidate_source_job() returns trigger
language plpgsql security definer set search_path='' as $invalidate$
begin
 if TG_OP='DELETE' then delete from mail_api.jobs where owner_id=OLD.owner_id; return OLD; end if;
 delete from mail_api.jobs where owner_id=NEW.owner_id; return NEW;
end $invalidate$;
revoke all on function mail_api.invalidate_source_job() from public,anon,authenticated,service_role,saldo_mail_web,saldo_mail_worker;
create trigger mail_reauthorization after insert on mail_api.pending for each row execute function mail_api.invalidate_source_job();
create trigger mail_disconnection after delete on mail_api.authorizations for each row execute function mail_api.invalidate_source_job();
grant create on schema mail_api to saldo_mail_custodian;
alter function mail_api.invalidate_source_job() owner to saldo_mail_custodian;
revoke create on schema mail_api from saldo_mail_custodian;
-- El operador carga owner_id/lectores y activa enabled únicamente tras el gate de datos reales. Sin LOGIN ni programación aquí.
`
}
