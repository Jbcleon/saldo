-- Rol propietario de los comandos: sin inicio de sesión, sin BYPASSRLS y con permisos mínimos.
do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'saldo_ledger') then
    create role saldo_ledger nologin noinherit;
  end if;
  if exists (
    select from pg_catalog.pg_roles
    where rolname = 'saldo_ledger' and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole)
  ) then
    raise exception 'saldo_ledger ya existe con más privilegios de los previstos';
  end if;
end
$$;
-- Permite transferirle funciones sin heredar sus privilegios.
grant saldo_ledger to current_user with inherit false, set true;

-- Las funciones nuevas no quedan ejecutables por PUBLIC: cada permiso se concede de forma explícita.
alter default privileges revoke execute on functions from public;

-- La Data API solo publica `public`: aquí viven la identidad, la idempotencia y las funciones auxiliares.
create schema private;
revoke all on schema private from public;
grant usage on schema private to authenticated, saldo_ledger;

do $$
begin
  if not pg_catalog.has_schema_privilege('saldo_ledger', 'auth', 'usage') then
    grant usage on schema auth to saldo_ledger;
  end if;
end
$$;

-- Sin espacios en los extremos. La lista es la de `trim()` en JavaScript: `\s` de PostgreSQL depende del idioma del servidor.
create domain private.label as text check (
  char_length(value) between 1 and 120
  and value !~ '^[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  and value !~ '[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$'
);

create table public.units (
  code  text primary key check (code ~ '^[A-Z]{3}$'),
  scale smallint not null check (scale between 0 and 12),
  kind  text not null check (kind in ('currency', 'index'))
);
insert into public.units (code, scale, kind) values
  ('CLP', 0, 'currency'), ('CLF', 4, 'index'), ('USD', 2, 'currency'), ('EUR', 2, 'currency'),
  ('GBP', 2, 'currency'), ('BRL', 2, 'currency'), ('ARS', 2, 'currency'), ('PEN', 2, 'currency'),
  ('JPY', 0, 'currency');

-- El propietario es de Saldo, no de Auth: ninguna clave foránea sale hacia `auth`.
create table public.owners (
  id         uuid primary key default gen_random_uuid(),
  base_unit  text not null references public.units,
  created_at timestamptz not null default now(),
  -- Destino de la clave foránea que fija la unidad de contabilización de cada asiento.
  unique (id, base_unit)
);

create table private.identity_links (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.owners,
  subject    text not null check (char_length(subject) between 1 and 200),
  reason     private.label not null,
  linked_at  timestamptz not null default now(),
  revoked_at timestamptz check (revoked_at >= linked_at)
);
create unique index identity_links_active_subject on private.identity_links (subject) where revoked_at is null;
create unique index identity_links_active_owner on private.identity_links (owner_id) where revoked_at is null;
create index identity_links_owner on private.identity_links (owner_id);

/* Propietario de la sesión, o null. Es `security definer` para que nadie más pueda leer los vínculos. */
create function private.current_owner() returns uuid
language sql stable security definer set search_path = ''
as $$
  select link.owner_id from private.identity_links link
  where link.subject = (select auth.uid()) and link.revoked_at is null
$$;

/* Rechaza cambios incluso del administrador: el historial solo crece. */
create function private.reject_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception using errcode = 'restrict_violation', message = format('%s es inmutable', tg_table_name);
end
$$;

/* La fila solo puede pasar de vigente a revocada. */
create function private.guard_revocation() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.revoked_at is not null or new.revoked_at is null
    or (to_jsonb(new) - 'revoked_at') <> (to_jsonb(old) - 'revoked_at') then
    raise exception using errcode = 'restrict_violation', message = format('%s solo se puede revocar', tg_table_name);
  end if;
  return new;
end
$$;

create trigger owners_immutable before update or delete or truncate on public.owners
  for each statement execute function private.reject_change();
create trigger identity_links_permanent before delete or truncate on private.identity_links
  for each statement execute function private.reject_change();
create trigger identity_links_guard before update on private.identity_links
  for each row execute function private.guard_revocation();

alter table public.units enable row level security;
alter table public.owners enable row level security;
alter table private.identity_links enable row level security;

create policy units_read on public.units for select to authenticated, saldo_ledger using (true);
create policy owners_read on public.owners for select to authenticated, saldo_ledger
  using (id = (select private.current_owner()));
-- Compara con la sesión y no con `current_owner()`, que depende de esta tabla.
create policy identity_links_read on private.identity_links for select to saldo_ledger
  using (subject = (select auth.uid()));

revoke all on public.units, public.owners, private.identity_links from public, anon, authenticated, service_role;
grant select on public.units, public.owners to authenticated, saldo_ledger;
grant select on private.identity_links to saldo_ledger;

grant execute on function private.current_owner() to authenticated;

grant create on schema private to saldo_ledger;
alter function private.current_owner() owner to saldo_ledger;
revoke create on schema private from saldo_ledger;
