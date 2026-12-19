import { BACKUP_TABLES } from './backup'

/** Plan administrativo: no se aplica al migrar el producto ni acepta nombres de roles del cliente. */
export function backupAccessPlan(schema: string, scope: 'administrative' | 'owned' = 'administrative'): string {
  if (!/^\d{14}_[a-z_]+\.sql$/.test(schema)) throw new Error('Versión de esquema inválida')
  const names = BACKUP_TABLES.map((name) => `'${name}'`).join(',')
  const policies = BACKUP_TABLES.map(
    (name) => `grant select on ${name} to saldo_backup_reader;
create policy backup_snapshot_read on ${name} for select to saldo_backup_reader using (true);`,
  ).join('\n')
  const bootstrap = `
do $$ begin
  if exists(select from pg_roles where rolname in ('saldo_backup_reader','saldo_backup_operator')) then
    raise exception 'Los roles de respaldo ya existen; revisar sin reemplazarlos';
  end if;
  create role saldo_backup_reader nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
  create role saldo_backup_operator nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
end $$;
grant saldo_backup_reader to current_user with inherit false, set true;
create schema backup_api;
revoke all on schema backup_api from public,anon,authenticated,service_role;
grant usage on schema backup_api to saldo_backup_reader,saldo_backup_operator;
grant usage on schema public,private to saldo_backup_reader;
`
  if (scope === 'owned') return bootstrap
  return (
    bootstrap +
    `
${policies}
create function backup_api.snapshot() returns text
language plpgsql stable security definer set search_path='' set timezone='UTC' as $snapshot$
declare name text; content text; body text[] := array[]::text[]; manifest jsonb := '[]'::jsonb;
  expected constant text[] := array[${names}];
begin
  if exists(select from pg_class where relkind in ('r','p') and relnamespace in ('public'::regnamespace,'private'::regnamespace)
    and format('%s.%s',relnamespace::regnamespace,relname) <> all(expected || array['public.units'])) then
    raise exception 'Hay tablas fuera del contrato de respaldo';
  end if;
  foreach name in array expected loop
    execute format('select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text collate "C"), ''[]'')::text from %s t',name)
      into content;
    body := array_append(body,content);
    manifest := manifest || jsonb_build_array(jsonb_build_object('name',name,
      'sha256',encode(sha256(convert_to(content,'UTF8')),'hex')));
  end loop;
  return jsonb_build_object('format',1,'schema','${schema}','tables',manifest)::text || E'\\n' || array_to_string(body,E'\\n');
end $snapshot$;
revoke all on function backup_api.snapshot() from public,anon,authenticated,service_role;
grant execute on function backup_api.snapshot() to saldo_backup_operator;
grant create on schema backup_api to saldo_backup_reader;
alter function backup_api.snapshot() owner to saldo_backup_reader;
revoke create on schema backup_api from saldo_backup_reader;
-- Sin LOGIN ni contraseña hasta aprobar el plan y provisionar el secreto por un canal privado.
`
  )
}
