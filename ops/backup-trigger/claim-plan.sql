-- PLAN OPERACIONAL SEPARADO, SIN APLICAR. Cargar solo tras autorización y revisión SQL.
-- No contiene secretos ni tablas financieras/Auth. No sustituye los grants seguros de la cola pg_net.
begin;
do $approval$ begin
 if current_setting('saldo.backup_trigger_approved',true) is distinct from 'explicit-owner-approval'
 then raise exception 'Guardia de despacho no autorizada'; end if;
end $approval$;
create role saldo_dispatch_guard nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
create schema backup_dispatch;
revoke all on schema backup_dispatch from public,anon,authenticated,service_role;
create table backup_dispatch.guard (
 singleton boolean primary key default true check(singleton),
 secret_sha256 text not null check(secret_sha256 ~ '^[a-f0-9]{64}$'),
 last_slot bigint check(last_slot >= 0)
);
alter table backup_dispatch.guard enable row level security;
alter table backup_dispatch.guard force row level security;
revoke all on backup_dispatch.guard from public,anon,authenticated,service_role;
grant usage on schema backup_dispatch,extensions to saldo_dispatch_guard;
grant select,update on backup_dispatch.guard to saldo_dispatch_guard;
create policy guard_read on backup_dispatch.guard for select to saldo_dispatch_guard using(true);
create policy guard_update on backup_dispatch.guard for update to saldo_dispatch_guard using(true) with check(true);
create policy guard_admin on backup_dispatch.guard to current_user using(true) with check(true);
create function public.claim_backup_dispatch(claim_secret text) returns boolean
language sql volatile security definer set search_path='' as $fn$
 with claim as (
  update backup_dispatch.guard
  set last_slot=floor(extract(epoch from statement_timestamp())/28800)::bigint
  where singleton
   and claim_secret ~ '^[A-Za-z0-9_-]{43,128}$'
   and secret_sha256=encode(extensions.digest(claim_secret,'sha256'),'hex')
   and (last_slot is null or last_slot < floor(extract(epoch from statement_timestamp())/28800)::bigint)
  returning 1
 ) select exists(select from claim)
$fn$;
revoke all on function public.claim_backup_dispatch(text) from public,anon,authenticated,service_role;
-- Permiso único de la Data API: secreto distinto, aleatorio y exclusivo de Edge; no permite leer estado ni resetearlo.
grant execute on function public.claim_backup_dispatch(text) to anon;
grant create on schema public to saldo_dispatch_guard;
alter function public.claim_backup_dispatch(text) owner to saldo_dispatch_guard;
revoke create on schema public from saldo_dispatch_guard;
-- El operador carga UNA fila con SHA256 de BACKUP_CLAIM_SECRET por canal privado, fuera del repo/logs.
-- Sin fila el guard devuelve false: no se despacha. Nunca guardar el secreto en texto claro en esta tabla.
commit;
