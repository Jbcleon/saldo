-- Sustituto local de lo que Amplify entrega ya creado: roles de la Data API, `auth.uid()` y el rol que migra.
-- Solo para pruebas. Nunca se aplica en un entorno desplegado.
do $$
declare
  role_options constant jsonb := '{
    "anon": "nologin noinherit",
    "authenticated": "nologin noinherit",
    "service_role": "nologin noinherit bypassrls",
    "saldo_api": "login noinherit",
    "saldo_migrator": "login createrole"
  }';
  item record;
begin
  for item in select * from jsonb_each_text(role_options) loop
    if not exists (select from pg_roles where rolname = item.key) then
      execute format('create role %I %s', item.key, item.value);
    end if;
  end loop;
end
$$;

-- La Data API inicia sesión con un rol sin privilegios y cambia al de la solicitud.
grant anon, authenticated, service_role to saldo_api;

create schema auth;
grant usage on schema auth to public;
create function auth.uid() returns text
language sql stable set search_path = ''
as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub' $$;

grant create on schema public to saldo_migrator;
do $$ begin execute format('grant create on database %I to saldo_migrator', current_database()); end $$;
