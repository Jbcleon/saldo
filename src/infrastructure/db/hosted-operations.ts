/** Guardia operacional aditiva sobre el plan reducido de respaldos. No publica funciones en la Data API. */
export const BACKUP_JOB_GUARD = `
create table backup_api.job_clock (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 last_slot bigint check(last_slot>=0)
);
alter table backup_api.job_clock enable row level security;
alter table backup_api.job_clock force row level security;
revoke all on backup_api.job_clock from public,anon,authenticated,service_role,saldo_backup_operator,saldo_backup_reader;
grant select,update on backup_api.job_clock to saldo_backup_custodian;
create policy clock_admin on backup_api.job_clock to current_user using(true) with check(true);
create policy clock_custodian on backup_api.job_clock to saldo_backup_custodian using(true) with check(true);
insert into backup_api.job_clock(singleton) values(true);
create function backup_api.claim_job() returns boolean language sql security definer set search_path='' as $claim$
 with accepted as (
  update backup_api.job_clock set last_slot=floor(extract(epoch from statement_timestamp())/28800)::bigint
  where singleton and enabled and exists(select from backup_api.configuration where singleton)
   and (last_slot is null or last_slot<floor(extract(epoch from statement_timestamp())/28800)::bigint)
  returning 1
 ) select exists(select from accepted)
$claim$;
revoke all on function backup_api.claim_job() from public,anon,authenticated,service_role,saldo_backup_reader;
grant execute on function backup_api.claim_job() to saldo_backup_operator;
grant create on schema backup_api to saldo_backup_custodian;
alter function backup_api.claim_job() owner to saldo_backup_custodian;
revoke create on schema backup_api from saldo_backup_custodian;
-- No habilitar enabled hasta verificar custodia, carpetas, monitor, restauración y autorización operacional.
`
