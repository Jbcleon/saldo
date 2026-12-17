/** Adaptación de plataforma; las migraciones originales permanecen inmutables. */
export const SUPABASE_DEFAULT_PRIVILEGES = [
  'alter default privileges in schema public revoke execute on functions from public, anon, authenticated, service_role;',
  '',
].join('\n')
export const SUPABASE_PERMISSIONS = [
  SUPABASE_DEFAULT_PRIVILEGES,
  'revoke all on all functions in schema public, private from public, anon, service_role;',
].join('\n')

// El rol que migra puede llamar auth.uid(), pero no delegar USAGE del esquema administrado.
// Este puente no lee datos ni recibe argumentos. Los comandos siguen perteneciendo a saldo_ledger.
export const SUPABASE_IDENTITY_BRIDGE = `create function private.platform_subject() returns text
language sql stable security definer set search_path = ''
as $$ select auth.uid()::text $$;
revoke all on function private.platform_subject() from public, anon, authenticated, service_role;
grant execute on function private.platform_subject() to saldo_ledger;`

export const NATIVE_AUTH_GRANT = `do $$
begin
  if not pg_catalog.has_schema_privilege('saldo_ledger', 'auth', 'usage') then
    grant usage on schema auth to saldo_ledger;
  end if;
end
$$;`
const IDENTITY = '20261212231000_identity.sql'
export const AUTH_UID_OCCURRENCES: Readonly<Record<string, number>> = {
  [IDENTITY]: 2,
  '20261217220000_spaces.sql': 4,
  '20261212231300_commands.sql': 2,
  '20261213190100_reviews_and_categories.sql': 2,
  '20261214100000_imports.sql': 1,
}

export function supabaseMigration(name: string, sql: string): string {
  if ((sql.match(/auth\.uid\(\)/g)?.length ?? 0) !== (AUTH_UID_OCCURRENCES[name] ?? 0))
    throw new Error('La migración de identidad cambió: revisa su adaptación')
  let adapted = sql.replaceAll('auth.uid()', 'private.platform_subject()')
  if (name !== IDENTITY) return adapted
  if (adapted.split(NATIVE_AUTH_GRANT).length !== 2)
    throw new Error('La migración de identidad cambió: revisa su adaptación')
  adapted = adapted.replace(NATIVE_AUTH_GRANT, () => SUPABASE_IDENTITY_BRIDGE)
  return SUPABASE_DEFAULT_PRIVILEGES + adapted
}

/** Actualización acotada de destinos que ya materializaron la primera versión del adaptador. */
export const SUPABASE_IDENTITY_UPGRADE = `do $saldo_bridge_upgrade$
declare
  item record;
  migration_role name := current_user;
  expected text[] := array['audit_category','audit_import','current_owner','enqueue_review','record_command','resolve_review'];
begin
  execute $bridge_ddl$${SUPABASE_IDENTITY_BRIDGE.replace('create function', 'create or replace function')}$bridge_ddl$;
  grant create on schema private to saldo_ledger;
  if (select count(*) from pg_catalog.pg_proc where pronamespace='private'::regnamespace and proname=any(expected)) <> 6 then
    raise exception 'Identidad de plataforma inesperada';
  end if;
  for item in
    select oid, prosrc, pg_catalog.pg_get_userbyid(proowner) as owner, pg_catalog.pg_get_functiondef(oid) as definition
    from pg_catalog.pg_proc where pronamespace='private'::regnamespace and proname=any(expected)
  loop
    if position('auth.uid()' in item.prosrc) > 0 then
      if regexp_count(item.prosrc, 'auth\\.uid\\(\\)') <> 1 then
        raise exception 'Llamadas de identidad inesperadas';
      end if;
      if item.owner = 'saldo_ledger' then
        set local role saldo_ledger;
      elsif item.owner <> migration_role then
        raise exception 'Propietario de función inesperado';
      end if;
      execute replace(replace(item.definition, 'auth.uid()::text', 'private.platform_subject()'),
        'auth.uid()', 'private.platform_subject()');
      execute format('set local role %I', migration_role);
    elsif position('private.platform_subject()' in item.prosrc) = 0 then
      raise exception 'Función de identidad inesperada';
    end if;
  end loop;
  alter policy identity_links_read on private.identity_links using (subject = (select private.platform_subject()));
  revoke create on schema private from saldo_ledger;
end
$saldo_bridge_upgrade$;`

/** Se aplica después del esquema: Auth valida firma/expiración antes de fijar claims para SQL. */
export const SUPABASE_ACCESS_GUARD = `create or replace function private.platform_subject() returns text
language sql stable security definer set search_path = ''
as $$
  select auth.uid()::text
  where exists (
    select from auth.sessions s where s.id::text = auth.jwt()->>'session_id' and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > now())
  ) and (
    auth.jwt()->>'aal' = 'aal2' or not (
      exists(select from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified') or
      exists(select from public.space_preferences p join private.identity_links l on l.owner_id=p.owner_id
        where l.subject=auth.uid()::text and l.revoked_at is null and p.mfa_required)
    )
  )
$$;
revoke all on function private.platform_subject() from public, anon, authenticated, service_role;
grant execute on function private.platform_subject() to saldo_ledger;`
