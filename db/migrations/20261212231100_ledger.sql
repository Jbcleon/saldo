-- Orígenes de datos. La conexión forma parte de la clave de idempotencia.
create table public.connections (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.owners,
  source     text not null check (source in ('file', 'email', 'shortcut', 'api')),
  label      private.label not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (owner_id, id, source)
);

-- Publicaciones oficiales. Las carga el administrador; ninguna sesión puede declararlas. `published_for` es la fecha de
-- vigencia del valor. Un error se corrige revocando la fila y agregando otra.
create table public.official_quotes (
  id            uuid primary key default gen_random_uuid(),
  provider      text not null check (provider in ('sii_uf', 'bcch_fx')),
  base          text not null references public.units,
  quote         text not null references public.units,
  rate          numeric not null check (rate > 0 and rate < 1e12 and scale(rate) <= 12),
  published_for date not null,
  reference     text not null check (char_length(reference) between 1 and 200),
  recorded_at   timestamptz not null default clock_timestamp(),
  revoked_at    timestamptz check (revoked_at >= recorded_at),
  check (base <> quote),
  check ((provider = 'sii_uf') = (base = 'CLF')),
  check (provider <> 'sii_uf' or quote = 'CLP')
);
create unique index official_quotes_active on public.official_quotes (provider, base, quote, published_for)
  where revoked_at is null;

-- Un registro por comando aceptado: identifica el reintento y guarda su resultado original.
create table private.commands (
  id            uuid primary key,
  owner_id      uuid not null references public.owners,
  source        text not null check (source in ('manual', 'file', 'email', 'shortcut', 'api')),
  connection_id uuid,
  reference     text not null check (char_length(reference) between 1 and 200),
  name          text not null,
  content_hash  bytea not null check (octet_length(content_hash) = 32),
  response      jsonb not null,
  recorded_at   timestamptz not null default clock_timestamp(),
  check (source = 'manual' or connection_id is not null),
  constraint commands_idempotency_key unique nulls not distinct (owner_id, source, connection_id, reference),
  unique (id, owner_id),
  foreign key (owner_id, connection_id, source) references public.connections (owner_id, id, source)
);
create index commands_connection on private.commands (owner_id, connection_id, source);

-- Operaciones sin evidencia suficiente. No son asientos. Su clave de idempotencia es independiente de la del ledger: la
-- misma clave se puede confirmar después, y desde entonces la revisión deja de estar pendiente.
create table public.reviews (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.owners,
  source        text not null check (source in ('manual', 'file', 'email', 'shortcut', 'api')),
  connection_id uuid,
  reference     text not null check (char_length(reference) between 1 and 200),
  operation     jsonb not null,
  reason        private.label not null,
  content_hash  bytea not null check (octet_length(content_hash) = 32),
  recorded_at   timestamptz not null default clock_timestamp(),
  check (source = 'manual' or connection_id is not null),
  constraint reviews_idempotency_key unique nulls not distinct (owner_id, source, connection_id, reference),
  foreign key (owner_id, connection_id, source) references public.connections (owner_id, id, source)
);
create index reviews_connection on public.reviews (owner_id, connection_id, source);

create table public.audit_events (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.owners,
  command_id  uuid,
  actor       text not null,
  action      text not null,
  entity_id   uuid not null,
  detail      jsonb not null default '{}',
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
create index audit_events_owner on public.audit_events (owner_id, recorded_at desc);
create index audit_events_command on public.audit_events (command_id, owner_id);

-- Cuentas contables: productos del usuario y cuentas nominales. No existe una columna de saldo.
create table public.accounts (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.owners,
  command_id    uuid,
  product_kind  text,
  system_role   text,
  class         text not null generated always as (
    case
      when product_kind in (
        'checking', 'demand', 'cash', 'savings', 'investment', 'physical_asset', 'loan_granted'
      ) then 'asset'
      when product_kind in ('credit_card', 'personal_loan', 'consumer_loan', 'mortgage') then 'liability'
      when system_role = 'opening_balance' then 'equity'
      when system_role in ('income', 'fx_gain', 'uf_gain', 'rounding_gain') then 'income'
      when system_role in ('expense', 'fees', 'interest', 'fx_loss', 'uf_loss', 'rounding_loss') then 'expense'
    end
  ) stored,
  unit          text not null references public.units,
  name          private.label,
  institution   private.label,
  opened_on     date,
  -- Declarado al abrir. `private.opening_known` considera además los asientos de apertura.
  opening_known boolean,
  closed_on     date check (closed_on >= opened_on),
  created_at    timestamptz not null default now(),
  check ((product_kind is null) <> (system_role is null)),
  check (
    case when product_kind is null
      then num_nonnulls(command_id, name, institution, opened_on, opening_known, closed_on) = 0
      else num_nulls(command_id, name, opened_on, opening_known) = 0
    end
  ),
  unique (owner_id, system_role),
  unique (id, owner_id, unit),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
create index accounts_command on public.accounts (command_id, owner_id);
create index accounts_unit on public.accounts (unit);

create table public.journal_entries (
  id               uuid primary key,
  owner_id         uuid not null references public.owners,
  command_id       uuid not null,
  -- Orden de escritura dentro del propietario, sin saltos. Permite recalcular la historia completa.
  number           integer not null check (number > 0),
  kind             text not null check (
    kind in ('opening', 'expense', 'income', 'own_transfer', 'debt_payment', 'refund', 'reversal')
  ),
  occurred_on      date not null,
  posted_on        date not null,
  description      private.label not null,
  book_unit        text not null,
  -- Detecta partidas agregadas después de confirmar el asiento.
  posting_count    smallint not null check (posting_count between 2 and 100),
  related_entry_id uuid,
  reverses_id      uuid unique,
  -- Lo que se pidió. Las partidas se derivan de aquí y de los saldos anteriores.
  intent           jsonb,
  -- Cuentas cuyo costo se desconoce: su diferencia realizada no se midió y nunca se informa como cero.
  unmeasured_fx    uuid[] not null default '{}' check (cardinality(unmeasured_fx) <= 2),
  unmeasured_uf    uuid[] not null default '{}' check (cardinality(unmeasured_uf) <= 2),
  recorded_at      timestamptz not null default clock_timestamp(),
  check ((kind = 'refund') = (related_entry_id is not null)),
  check ((kind = 'reversal') = (reverses_id is not null)),
  check ((kind in ('opening', 'reversal')) = (intent is null)),
  unique (owner_id, number),
  unique (id, owner_id),
  unique (command_id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (owner_id, book_unit) references public.owners (id, base_unit),
  foreign key (related_entry_id, owner_id) references public.journal_entries (id, owner_id),
  foreign key (reverses_id, owner_id) references public.journal_entries (id, owner_id)
);
create index journal_entries_timeline
  on public.journal_entries (owner_id, occurred_on desc, recorded_at desc, id desc);
create index journal_entries_related on public.journal_entries (related_entry_id, owner_id)
  where related_entry_id is not null;

-- Débito positivo, crédito negativo. Los importes son enteros en la unidad menor de cada unidad.
create table public.postings (
  id           uuid primary key default gen_random_uuid(),
  entry_id     uuid not null,
  position     smallint not null check (position between 1 and 100),
  owner_id     uuid not null,
  account_id   uuid not null,
  unit         text not null,
  amount       bigint not null check (amount >= -9223372036854775807),
  book_amount  bigint not null check (book_amount >= -9223372036854775807),
  fx_rate      numeric check (fx_rate > 0 and fx_rate < 1e12 and scale(fx_rate) <= 12),
  fx_date      date,
  fx_source    text check (fx_source in ('operation', 'official', 'manual')),
  fx_reference text check (char_length(fx_reference) <= 200),
  fx_provider  text check (fx_provider in ('sii_uf', 'bcch_fx')),
  valuation    text check (valuation = 'carryover'),
  check (num_nonnulls(fx_rate, fx_date, fx_source) in (0, 3)),
  check (fx_rate is not null or num_nonnulls(fx_reference, fx_provider) = 0),
  check (valuation is null or (fx_rate is null and amount <> 0)),
  unique (entry_id, position),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id),
  -- Cada cuenta recibe solo su propia unidad y solo partidas de su propietario.
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index postings_account on public.postings (account_id, entry_id);

create table public.categories (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default private.current_owner() references public.owners,
  parent_id   uuid,
  name        private.label not null,
  created_at  timestamptz not null default now(),
  archived_at timestamptz,
  unique (id, owner_id),
  foreign key (parent_id, owner_id) references public.categories (id, owner_id)
);
create unique index categories_name on public.categories (owner_id, parent_id, lower(name)) nulls not distinct;
create index categories_parent on public.categories (parent_id, owner_id) where parent_id is not null;

-- Cada clasificación es una versión nueva. La vigente es la mayor; las anteriores quedan como historial.
create table public.classifications (
  id          uuid primary key,
  owner_id    uuid not null references public.owners,
  entry_id    uuid not null,
  version     integer not null check (version > 0),
  command_id  uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (entry_id, version),
  unique (id, owner_id),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
create index classifications_command on public.classifications (command_id, owner_id);
create index classifications_owner on public.classifications (owner_id);

create table public.classification_splits (
  classification_id uuid not null,
  category_id       uuid not null,
  owner_id          uuid not null,
  unit              text not null references public.units,
  amount            bigint not null check (amount > 0),
  primary key (classification_id, category_id),
  foreign key (classification_id, owner_id) references public.classifications (id, owner_id),
  foreign key (category_id, owner_id) references public.categories (id, owner_id)
);
create index classification_splits_category on public.classification_splits (category_id, owner_id);

/* Última defensa, al confirmar la transacción: vale para cualquier rol y también al restaurar un respaldo. */
create function private.assert_entry_balanced() returns trigger
language plpgsql set search_path = ''
as $$
declare
  target uuid := coalesce(to_jsonb(new) ->> 'entry_id', to_jsonb(new) ->> 'id')::uuid;
begin
  if not exists (
    select from public.journal_entries entry
    join public.postings posting on posting.entry_id = entry.id
    where entry.id = target
    group by entry.id
    having sum(posting.book_amount) = 0 and count(*) = entry.posting_count
  ) then
    raise exception using errcode = 'P0001', message = 'unbalanced';
  end if;
  return null;
end
$$;
create constraint trigger journal_entries_balanced after insert on public.journal_entries
  deferrable initially deferred for each row execute function private.assert_entry_balanced();
create constraint trigger postings_balanced after insert on public.postings
  deferrable initially deferred for each row execute function private.assert_entry_balanced();

/* Una cuenta puede cambiar de nombre o cerrarse, pero no de naturaleza ni de propietario. */
create function private.guard_account() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- `class` es una columna generada: en un trigger BEFORE todavía no tiene valor.
  if (to_jsonb(new) - array['name', 'institution', 'closed_on', 'class'])
    <> (to_jsonb(old) - array['name', 'institution', 'closed_on', 'class']) then
    raise exception using errcode = 'restrict_violation', message = 'la identidad de una cuenta es inmutable';
  end if;
  return new;
end
$$;
create trigger accounts_guard before update on public.accounts
  for each row execute function private.guard_account();
create trigger accounts_permanent before delete or truncate on public.accounts
  for each statement execute function private.reject_change();

create trigger official_quotes_permanent before delete or truncate on public.official_quotes
  for each statement execute function private.reject_change();
create trigger official_quotes_guard before update on public.official_quotes
  for each row execute function private.guard_revocation();
alter table public.official_quotes enable row level security;
revoke all on public.official_quotes from public, anon, authenticated, service_role;
create policy official_quotes_read on public.official_quotes for select to authenticated, saldo_ledger using (true);
grant select on public.official_quotes to authenticated, saldo_ledger;

do $$
declare
  item text;
begin
  foreach item in array array[
    'private.commands', 'public.reviews', 'public.audit_events', 'public.journal_entries', 'public.postings',
    'public.classifications', 'public.classification_splits'
  ] loop
    execute format(
      'create trigger append_only before update or delete or truncate on %s
         for each statement execute function private.reject_change()', item);
  end loop;

  -- RLS y permisos. La app solo lee; el rol de los comandos lee y agrega, siempre dentro del mismo propietario.
  foreach item in array array[
    'public.connections', 'private.commands', 'public.reviews', 'public.audit_events', 'public.accounts', 'public.journal_entries',
    'public.postings', 'public.categories', 'public.classifications', 'public.classification_splits'
  ] loop
    execute format('alter table %s enable row level security', item);
    execute format('revoke all on %s from public, anon, authenticated, service_role', item);
    execute format(
      'create policy ledger_select on %s for select to saldo_ledger
         using (owner_id = (select private.current_owner()))', item);
    execute format('grant select on %s to saldo_ledger', item);
    if item <> 'private.commands' then
      execute format(
        'create policy owner_select on %s for select to authenticated
           using (owner_id = (select private.current_owner()))', item);
      execute format('grant select on %s to authenticated', item);
    end if;
    if item not in ('public.connections', 'public.categories') then
      execute format(
        'create policy ledger_insert on %s for insert to saldo_ledger
           with check (owner_id = (select private.current_owner()))', item);
      execute format('grant insert on %s to saldo_ledger', item);
    end if;
  end loop;
end
$$;

-- Las categorías no son contables: se crean, renombran y archivan por la Data API. No se borran ni cambian de padre.
create policy owner_insert on public.categories for insert to authenticated
  with check (owner_id = (select private.current_owner()));
create policy owner_update on public.categories for update to authenticated
  using (owner_id = (select private.current_owner()))
  with check (owner_id = (select private.current_owner()));
grant insert (name, parent_id), update (name, archived_at) on public.categories to authenticated;

/*
 * Administración de identidades. Solo las ejecuta el administrador de la base: ni la app ni la automatización
 * reciben permiso.
 */
create function private.provision_owner(p_subject text, p_base_unit text, p_reason text) returns uuid
language plpgsql set search_path = ''
as $$
declare
  new_owner uuid;
begin
  insert into public.owners (base_unit) values (p_base_unit) returning id into new_owner;
  insert into private.identity_links (owner_id, subject, reason) values (new_owner, p_subject, p_reason);
  insert into public.accounts (owner_id, system_role, unit)
  select new_owner, role, p_base_unit
  from unnest(array[
    'opening_balance', 'income', 'expense', 'fees', 'interest', 'fx_gain', 'fx_loss', 'uf_gain', 'uf_loss',
    'rounding_gain', 'rounding_loss'
  ]) role;
  insert into public.audit_events (owner_id, actor, action, entity_id, detail)
  values (new_owner, 'admin:' || session_user, 'provision_owner', new_owner, jsonb_build_object('reason', p_reason));
  return new_owner;
end
$$;

/* Recuperación: revoca el vínculo vigente y autoriza otro. El acceso anterior termina en la misma transacción. */
create function private.relink_owner(p_owner uuid, p_subject text, p_reason text) returns void
language plpgsql set search_path = ''
as $$
declare
  previous text;
begin
  perform from public.owners where id = p_owner;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found';
  end if;
  update private.identity_links set revoked_at = clock_timestamp()
  where owner_id = p_owner and revoked_at is null
  returning subject into previous;
  insert into private.identity_links (owner_id, subject, reason, linked_at)
  values (p_owner, p_subject, p_reason, clock_timestamp());
  insert into public.audit_events (owner_id, actor, action, entity_id, detail)
  values (
    p_owner, 'admin:' || session_user, 'relink_owner', p_owner,
    jsonb_build_object('reason', p_reason, 'previousSubject', previous, 'subject', p_subject)
  );
end
$$;
