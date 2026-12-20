import { BACKUP_TABLES } from './backup'
import { ownedSnapshotFunction } from './owned-snapshot'

/** Plan administrativo separado de las migraciones financieras. Vault se provisiona por un canal privado. */
export function backupOperationsPlan(schema: string, scope: 'administrative' | 'owned' = 'administrative'): string {
  const policies =
    scope === 'owned'
      ? BACKUP_TABLES.map((table) => {
          const column = table === 'public.owners' ? 'id' : 'owner_id'
          const predicate =
            table === 'public.official_quotes'
              ? 'true'
              : `${column} = (select owner_id from backup_api.configuration where singleton)`
          return `grant select on ${table} to saldo_backup_reader; create policy backup_snapshot_read on ${table} for select to saldo_backup_reader using (${predicate});`
        }).join('\n')
      : ''
  return `
create role saldo_backup_custodian nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
grant saldo_backup_custodian to current_user with inherit false, set true;
create table backup_api.configuration (
  singleton boolean primary key default true check(singleton),
  owner_id uuid not null references public.owners,
  namespace text not null check(namespace in ('preview','personal')),
  client_id uuid not null,
  token_id uuid not null,
  public_key_sha256 text not null check(public_key_sha256 ~ '^[a-f0-9]{64}$')
);
create table backup_api.executions (
  at timestamptz primary key default clock_timestamp(),
  status text not null check(status in ('success','warning','failure')),
  name text,
  reason text check(reason in ('retention_failed','backup_failed','status_failed'))
);
alter table backup_api.configuration enable row level security;
alter table backup_api.configuration force row level security;
alter table backup_api.executions enable row level security;
alter table backup_api.executions force row level security;
revoke all on backup_api.configuration,backup_api.executions from public,anon,authenticated,service_role,saldo_backup_operator,saldo_backup_reader;
grant usage on schema backup_api,vault to saldo_backup_custodian;
grant select on backup_api.configuration to saldo_backup_custodian;
grant select(owner_id,singleton) on backup_api.configuration to saldo_backup_reader;
create policy backup_configuration_snapshot on backup_api.configuration for select to saldo_backup_reader using(true);
grant select,insert on backup_api.executions to saldo_backup_custodian;
create policy backup_configuration_admin on backup_api.configuration to current_user using(true) with check(true);
create policy backup_executions_admin_read on backup_api.executions for select to current_user using(true);
create policy backup_configuration_read on backup_api.configuration for select to saldo_backup_custodian using(true);
create policy backup_executions_read on backup_api.executions for select to saldo_backup_custodian using(true);
create policy backup_executions_insert on backup_api.executions for insert to saldo_backup_custodian with check(true);
${policies}
grant select on vault.decrypted_secrets to saldo_backup_custodian;
grant execute on function vault.update_secret(uuid,text,text,text,uuid) to saldo_backup_custodian;

create function backup_api.configuration() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('ownerId',c.owner_id,'namespace',c.namespace,'publicKeySha256',c.public_key_sha256,
 'authorization',jsonb_build_object('clientId',c.client_id,'refreshToken',v.decrypted_secret))
 from backup_api.configuration c join vault.decrypted_secrets v on v.id=c.token_id where c.singleton
$$;
create function backup_api.rotate_authorization(refresh text) returns void
language plpgsql security definer set search_path='' as $$
declare secret_id uuid;
begin
 if refresh is null or length(refresh) not between 1 and 16384 then raise exception 'Invalid backup authorization'; end if;
 select token_id into strict secret_id from backup_api.configuration where singleton;
 perform vault.update_secret(secret_id,refresh);
end $$;
create function backup_api.record(outcome jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
 if outcome is null or jsonb_typeof(outcome)<>'object' or length(outcome::text)>512
   or (outcome - array['at','status','name','reason']) <> '{}'::jsonb
   or coalesce(outcome->>'status','') not in ('success','warning','failure')
   or ((outcome->>'status')='success' and (outcome->>'name' is null or outcome->>'reason' is not null))
   or ((outcome->>'status')<>'success' and coalesce(outcome->>'reason','') not in ('retention_failed','backup_failed','status_failed'))
   or (outcome->>'name' is not null and (outcome->>'name') !~ '^saldo-v1-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z-[0-9a-f-]{36}.saldo.enc$')
 then raise exception 'Invalid backup outcome'; end if;
 insert into backup_api.executions(status,name,reason) values(outcome->>'status',outcome->>'name',outcome->>'reason');
end $$;
revoke all on function backup_api.configuration(),backup_api.rotate_authorization(text),backup_api.record(jsonb) from public,anon,authenticated,service_role,saldo_backup_reader;
grant execute on function backup_api.configuration(),backup_api.rotate_authorization(text),backup_api.record(jsonb) to saldo_backup_operator;
grant create on schema backup_api to saldo_backup_custodian;
alter function backup_api.configuration() owner to saldo_backup_custodian;
alter function backup_api.rotate_authorization(text) owner to saldo_backup_custodian;
alter function backup_api.record(jsonb) owner to saldo_backup_custodian;
revoke create on schema backup_api from saldo_backup_custodian;
grant create on schema backup_api to saldo_backup_reader;
do $install_owned_snapshot$
declare operator_name text:=current_user;
begin
 execute 'set local role saldo_backup_reader';
 execute $owned_ddl$${ownedSnapshotFunction(schema)}$owned_ddl$;
 revoke all on function backup_api.snapshot() from public,anon,authenticated,service_role;
 grant execute on function backup_api.snapshot() to saldo_backup_operator;
 execute format('set local role %I',operator_name);
end $install_owned_snapshot$;
revoke create on schema backup_api from saldo_backup_reader;
-- LOGIN, secreto de Vault y configuración se instalan después de revisar el plan y los costos.
`
}
