-- Planificación: lo que se espera cobrar o pagar. Nada de esto escribe asientos ni cambia saldos. Las tablas solo crecen:
-- cada cambio es una versión nueva y las anteriores quedan como historial.

/*
 * Lo guardado tiene que reproducir lo pedido, letra por letra: es lo que después permite recalcular la huella del comando.
 * También rechaza claves de más y otras escrituras del mismo valor.
 */
create function private.require_same(requested jsonb, saved jsonb) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if requested::text is distinct from saved::text then
    perform private.fail('invalid_input', 'noncanonical');
  end if;
end
$$;

-- Para que otras tablas se refieran a una cuenta sin repetir su unidad.
alter table public.accounts add unique (id, owner_id);

-- Lo que no puede cambiar de una recurrencia.
create table public.recurrences (
  id          uuid primary key,
  owner_id    uuid not null references public.owners,
  command_id  uuid not null unique,
  kind        text not null check (kind in ('income', 'expense')),
  unit        text not null references public.units,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
create index recurrences_owner on public.recurrences (owner_id);

create table public.recurrence_versions (
  command_id     uuid primary key,
  owner_id       uuid not null references public.owners,
  recurrence_id  uuid not null,
  version        integer not null check (version > 0),
  description    private.label not null,
  account_id     uuid not null,
  category_id    uuid,
  expected       text not null check (expected in ('fixed', 'variable')),
  -- Null solo en un importe variable sin base para estimarlo.
  amount         bigint check (amount > 0),
  period         text not null check (period in ('week', 'month')),
  every          smallint not null,
  -- Día pactado del mes, aunque el primer mes sea más corto.
  day            smallint check (day between 1 and 31),
  tolerance_days smallint not null check (tolerance_days between 0 and 15),
  starts_on      date not null,
  recorded_at    timestamptz not null default clock_timestamp(),
  unique (recurrence_id, version),
  check (expected = 'variable' or amount is not null),
  check ((period = 'month') = (day is not null)),
  check (every between 1 and case period when 'week' then 52 else 60 end),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (recurrence_id, owner_id) references public.recurrences (id, owner_id),
  foreign key (account_id, owner_id) references public.accounts (id, owner_id),
  foreign key (category_id, owner_id) references public.categories (id, owner_id)
);
create index recurrence_versions_owner on public.recurrence_versions (owner_id);
create index recurrence_versions_account on public.recurrence_versions (account_id, owner_id);
create index recurrence_versions_category on public.recurrence_versions (category_id, owner_id);

-- Último día en que puede haber una ocurrencia. Null la deja otra vez sin término.
create table public.recurrence_ends (
  command_id    uuid primary key,
  owner_id      uuid not null references public.owners,
  recurrence_id uuid not null,
  version       integer not null check (version > 0),
  ends_on       date,
  recorded_at   timestamptz not null default clock_timestamp(),
  unique (recurrence_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (recurrence_id, owner_id) references public.recurrences (id, owner_id)
);
create index recurrence_ends_owner on public.recurrence_ends (owner_id);

-- Qué pasó con cada ocurrencia. Rige la de mayor número.
create table public.occurrence_resolutions (
  command_id    uuid primary key,
  owner_id      uuid not null references public.owners,
  -- Orden de escritura dentro del propietario.
  number        integer not null check (number > 0),
  recurrence_id uuid not null,
  expected_on   date not null,
  state         text not null check (state in ('settled', 'confirmed', 'skipped', 'pending')),
  entry_id      uuid,
  note          private.label,
  -- Cuándo y por cuánto será, en la unidad de la recurrencia. No es un pago.
  confirmed_on  date,
  confirmed     bigint check (confirmed > 0),
  recorded_at   timestamptz not null default clock_timestamp(),
  unique (owner_id, number),
  check ((state = 'settled') = (entry_id is not null)),
  check (state = 'skipped' or note is null),
  check (num_nonnulls(confirmed_on, confirmed) = case state when 'confirmed' then 2 else 0 end),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (recurrence_id, owner_id) references public.recurrences (id, owner_id),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id)
);
create index occurrence_resolutions_recurrence on public.occurrence_resolutions (recurrence_id, expected_on, number desc);
create index occurrence_resolutions_entry on public.occurrence_resolutions (entry_id, owner_id);

/* Tabla de la que el propietario lee lo suyo y los comandos solo agregan. */
create function private.protect_history(item regclass) returns void
language plpgsql set search_path = ''
as $$
begin
  execute format(
    'create trigger append_only before update or delete or truncate on %s
       for each statement execute function private.reject_change()', item);
  execute format('alter table %s enable row level security', item);
  execute format('revoke all on %s from public, anon, authenticated, service_role', item);
  execute format(
    'create policy owner_select on %s for select to authenticated, saldo_ledger
       using (owner_id = (select private.current_owner()))', item);
  execute format(
    'create policy ledger_insert on %s for insert to saldo_ledger
       with check (owner_id = (select private.current_owner()))', item);
  execute format('grant select on %s to authenticated, saldo_ledger', item);
  execute format('grant insert on %s to saldo_ledger', item);
end
$$;
select private.protect_history(item) from unnest(array[
  'public.recurrences', 'public.recurrence_versions', 'public.recurrence_ends', 'public.occurrence_resolutions'
]::regclass[]) item;

/* Publica un comando de `private` como RPC. Corre como `saldo_ledger`, que no puede crear funciones por su cuenta. */
create function private.publish_command(command text) returns void
language plpgsql set search_path = ''
as $$
begin
  execute format('grant execute on function private.%I(jsonb) to authenticated', command);
  execute 'grant create on schema private to saldo_ledger';
  execute format('alter function private.%I(jsonb) owner to saldo_ledger', command);
  execute 'revoke create on schema private from saldo_ledger';
  execute format(
    'create function public.%1$I(request jsonb) returns jsonb language sql set search_path = ''''
       as $body$ select private.%1$I(request) $body$', command);
  execute format('grant execute on function public.%I(jsonb) to authenticated', command);
end
$$;

/* -------------------------------------------------- Condiciones y fechas */

create function private.recurrence_terms_json(terms public.recurrence_versions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'kind', recurrence.kind, 'description', terms.description, 'accountId', terms.account_id,
    'categoryId', terms.category_id, 'unit', recurrence.unit,
    'expected', jsonb_build_object('kind', terms.expected,
      case terms.expected when 'fixed' then 'amount' else 'estimate' end,
      private.optional_money(recurrence.unit, terms.amount)),
    'frequency', jsonb_build_object('period', terms.period, 'every', terms.every)
      || case when terms.day is not null then jsonb_build_object('day', terms.day) else '{}' end,
    'toleranceDays', terms.tolerance_days, 'startsOn', terms.starts_on
  )
  from public.recurrences recurrence where recurrence.id = terms.recurrence_id
$$;

/* Condiciones que rigen en algún momento: entre dos versiones de la misma fecha, la última. */
create function private.recurrence_terms(recurrence uuid) returns setof public.recurrence_versions
language sql stable set search_path = ''
as $$
  select distinct on (terms.starts_on) terms.* from public.recurrence_versions terms
  where terms.recurrence_id = recurrence
  order by terms.starts_on, terms.version desc
$$;

create function private.recurrence_end(recurrence uuid) returns date
language sql stable set search_path = ''
as $$
  select ending.ends_on from public.recurrence_ends ending
  where ending.recurrence_id = recurrence order by ending.version desc limit 1
$$;

/* El día `day` del mes que empieza en `month`; si no existe, el último. */
create function private.month_day(month date, day integer) returns date
language sql immutable set search_path = ''
as $$ select least(month + day - 1, (month + interval '1 month')::date - 1) $$;

/*
 * Espejo de `occurrencesOf`: fechas previstas hasta `until`, inclusive. Cada versión rige hasta el día anterior al inicio de
 * la siguiente y cuenta desde su propia primera fecha, así que un mes corto no corre las demás.
 */
create function private.occurrence_dates(recurrence uuid, until date) returns setof date
language sql stable set search_path = ''
as $$
  -- Materializado: si no, el término y el límite se volverían a calcular por cada fecha.
  with ranged as materialized (
    select terms.period, terms.every::integer as every, terms.day::integer as day, terms.starts_on,
      date_trunc('month', terms.starts_on::timestamp)::date as month,
      least(
        until, private.recurrence_end(recurrence), lead(terms.starts_on) over (order by terms.starts_on) - 1
      ) as last_day
    from private.recurrence_terms(recurrence) terms
  ), first as materialized (
    select ranged.*, case
      when ranged.period = 'month' and private.month_day(ranged.month, ranged.day) < ranged.starts_on
        then (ranged.month + interval '1 month')::date
      else ranged.month
    end as first_month
    from ranged
  )
  select expected.on_day from first
  cross join lateral generate_series(0, case first.period
    when 'week' then (first.last_day - first.starts_on) / (7 * first.every)
    else ((extract(year from first.last_day) - extract(year from first.first_month)) * 12
      + extract(month from first.last_day) - extract(month from first.first_month))::integer / first.every
  end) step
  cross join lateral (
    select case first.period
      when 'week' then first.starts_on + 7 * first.every * step
      else private.month_day((first.first_month + make_interval(months => first.every * step))::date, first.day)
    end as on_day
  ) expected
  where expected.on_day <= first.last_day
$$;

/*
 * Resoluciones vigentes hoy. Una deja de estarlo si su asiento se revirtió o si un cambio de condiciones quitó esa fecha, y
 * un asiento cumple una sola: la última a la que se vinculó.
 */
create function private.resolved_occurrences(owner uuid) returns setof public.occurrence_resolutions
language sql stable set search_path = ''
as $$
  with latest as (
    select distinct on (resolution.recurrence_id, resolution.expected_on) resolution.*
    from public.occurrence_resolutions resolution where resolution.owner_id = owner
    order by resolution.recurrence_id, resolution.expected_on, resolution.number desc
  ), dates as materialized (
    -- Las fechas de cada recurrencia se calculan una vez, no una por ocurrencia.
    select seen.recurrence_id, expected.on_day
    from (select latest.recurrence_id, max(latest.expected_on) as last_day from latest group by latest.recurrence_id) seen
    cross join lateral private.occurrence_dates(seen.recurrence_id, seen.last_day) expected (on_day)
  ), valid as (
    select latest.command_id, latest.entry_id,
      row_number() over (partition by latest.entry_id order by latest.number desc) as claim
    from latest
    join dates on (dates.recurrence_id, dates.on_day) = (latest.recurrence_id, latest.expected_on)
    where latest.state <> 'pending'
      and not exists (select from public.journal_entries reversal where reversal.reverses_id = latest.entry_id)
  )
  select saved.* from valid join public.occurrence_resolutions saved on saved.command_id = valid.command_id
  where valid.entry_id is null or valid.claim = 1
$$;

/* -------------------------------------------------- Comandos */

/* Lo que pidió cada comando, a partir de lo guardado. */
create function private.recurrence_content(saved public.recurrence_versions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('recurrenceId', (
    select recurrence.id from public.recurrences recurrence
    where recurrence.id = saved.recurrence_id and recurrence.command_id <> saved.command_id
  )) || private.recurrence_terms_json(saved)
$$;

create function private.recurrence_end_content(saved public.recurrence_ends) returns jsonb
language sql immutable set search_path = ''
as $$ select jsonb_build_object('recurrenceId', saved.recurrence_id, 'endsOn', saved.ends_on) $$;

create function private.resolution_json(saved public.occurrence_resolutions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('state', saved.state) || case saved.state
    when 'settled' then jsonb_build_object('entryId', saved.entry_id)
    when 'confirmed' then jsonb_build_object('date', saved.confirmed_on, 'amount', (
      select private.money_json(recurrence.unit, saved.confirmed)
      from public.recurrences recurrence where recurrence.id = saved.recurrence_id))
    when 'skipped' then jsonb_build_object('note', saved.note)
    else '{}'
  end
$$;

create function private.occurrence_content(saved public.occurrence_resolutions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'recurrenceId', saved.recurrence_id, 'expectedOn', saved.expected_on,
    'resolution', private.resolution_json(saved))
$$;

create function private.owned_recurrence(owner uuid, recurrence uuid) returns public.recurrences
language plpgsql stable set search_path = ''
as $$
declare
  result public.recurrences;
begin
  select * into result from public.recurrences owned where owned.id = recurrence and owned.owner_id = owner;
  if not found then
    perform private.fail('not_found', 'recurrence');
  end if;
  return result;
end
$$;

create function private.owned_account(owner uuid, account uuid) returns public.accounts
language plpgsql stable set search_path = ''
as $$
declare
  result public.accounts;
begin
  select * into result from public.accounts owned
  where owned.id = account and owned.owner_id = owner and owned.product_kind is not null;
  if not found then
    perform private.fail('not_found', 'account');
  end if;
  return result;
end
$$;

create function private.save_recurrence(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account public.accounts;
  category public.categories;
  recurrence public.recurrences;
  saved public.recurrence_versions;
  starts_on date;
  estimate jsonb;
  amount private.money;
  response jsonb;
begin
  perform private.require_keys(
    request, 'idempotency', 'recurrenceId', 'kind', 'description', 'accountId', 'categoryId', 'unit', 'expected',
    'frequency', 'toleranceDays', 'startsOn');
  context := private.begin_command(request -> 'idempotency', 'save_recurrence', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  starts_on := private.read_date(request -> 'startsOn');
  account := private.owned_account(context.owner_id, private.read_uuid(request -> 'accountId'));
  if account.closed_on is not null then
    perform private.fail('account_closed');
  elsif account.product_kind = 'credit_card' and request ->> 'kind' = 'income' then
    perform private.fail('invalid_input', 'income_in_card');
  end if;
  if request -> 'categoryId' <> 'null' then
    select * into category from public.categories owned
    where owned.id = private.read_uuid(request -> 'categoryId') and owned.owner_id = context.owner_id;
    if not found then
      perform private.fail('not_found', 'category');
    elsif category.archived_at is not null then
      perform private.fail('invalid_input', 'archived_category');
    end if;
  end if;
  if request -> 'recurrenceId' <> 'null' then
    recurrence := private.owned_recurrence(context.owner_id, private.read_uuid(request -> 'recurrenceId'));
    if (recurrence.kind, recurrence.unit) is distinct from (request ->> 'kind', request ->> 'unit') then
      perform private.fail('invalid_input', 'another_recurrence');
    elsif private.recurrence_end(recurrence.id) < starts_on then
      perform private.fail('invalid_input', 'ended');
    end if;
  end if;
  estimate := request -> 'expected' -> case request #>> '{expected,kind}' when 'fixed' then 'amount' else 'estimate' end;
  if estimate is distinct from 'null' then
    amount := private.read_positive_money(estimate);
    if amount.unit <> request ->> 'unit' then
      perform private.fail('invalid_input', 'expected');
    end if;
  end if;

  if recurrence.id is null then
    recurrence.id := gen_random_uuid();
    response := private.record_command(context, recurrence.id, jsonb_build_object('recurrenceId', recurrence.id));
    insert into public.recurrences (id, owner_id, command_id, kind, unit)
    values (recurrence.id, context.owner_id, context.command_id, request ->> 'kind', request ->> 'unit');
  else
    response := private.record_command(context, recurrence.id, jsonb_build_object('recurrenceId', recurrence.id));
  end if;
  insert into public.recurrence_versions (
    command_id, owner_id, recurrence_id, version, description, account_id, category_id, expected, amount, period, every,
    day, tolerance_days, starts_on
  ) values (
    context.command_id, context.owner_id, recurrence.id,
    (select coalesce(max(previous.version), 0) + 1 from public.recurrence_versions previous
      where previous.recurrence_id = recurrence.id),
    private.read_label(request -> 'description'), account.id, category.id, request #>> '{expected,kind}', amount.minor,
    request #>> '{frequency,period}', (request #>> '{frequency,every}')::smallint,
    (request #>> '{frequency,day}')::smallint, (request ->> 'toleranceDays')::smallint, starts_on
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.recurrence_content(saved));
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.end_recurrence(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  recurrence public.recurrences;
  saved public.recurrence_ends;
  ends_on date;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'recurrenceId', 'endsOn');
  context := private.begin_command(request -> 'idempotency', 'end_recurrence', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  recurrence := private.owned_recurrence(context.owner_id, private.read_uuid(request -> 'recurrenceId'));
  if request -> 'endsOn' <> 'null' then
    ends_on := private.read_date(request -> 'endsOn');
  end if;

  response := private.record_command(context, recurrence.id, jsonb_build_object('recurrenceId', recurrence.id));
  insert into public.recurrence_ends (command_id, owner_id, recurrence_id, version, ends_on)
  values (
    context.command_id, context.owner_id, recurrence.id,
    (select coalesce(max(previous.version), 0) + 1 from public.recurrence_ends previous
      where previous.recurrence_id = recurrence.id),
    ends_on
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.recurrence_end_content(saved));
  return response;
exception
  when unique_violation then raise;
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/*
 * Vincula un movimiento ya registrado, confirma fecha e importe, omite la ocurrencia o la deja otra vez pendiente. Nunca
 * registra el movimiento.
 */
create function private.resolve_occurrence(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  recurrence public.recurrences;
  entry public.journal_entries;
  saved public.occurrence_resolutions;
  resolution jsonb := request -> 'resolution';
  expected date;
  confirmed_on date;
  confirmed private.money;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'recurrenceId', 'expectedOn', 'resolution');
  context := private.begin_command(request -> 'idempotency', 'resolve_occurrence', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  recurrence := private.owned_recurrence(context.owner_id, private.read_uuid(request -> 'recurrenceId'));
  expected := private.read_date(request -> 'expectedOn');
  if expected not in (select private.occurrence_dates(recurrence.id, expected)) then
    perform private.fail('invalid_input', 'expected_on');
  end if;
  if resolution ->> 'state' = 'settled' then
    select * into entry from public.journal_entries owned
    where owned.id = private.read_uuid(resolution -> 'entryId') and owned.owner_id = context.owner_id;
    if not found then
      perform private.fail('not_found', 'entry');
    elsif exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id) then
      perform private.fail('already_reversed');
    elsif entry.kind <> recurrence.kind then
      perform private.fail('invalid_input', 'kind');
    elsif exists (
      select from private.resolved_occurrences(context.owner_id) other
      where other.entry_id = entry.id and (other.recurrence_id, other.expected_on) <> (recurrence.id, expected)
    ) then
      perform private.fail('invalid_input', 'already_linked');
    end if;
  elsif resolution ->> 'state' = 'confirmed' then
    confirmed_on := private.read_date(resolution -> 'date');
    confirmed := private.read_positive_money(resolution -> 'amount');
    if confirmed.unit <> recurrence.unit then
      perform private.fail('unit_mismatch');
    end if;
  end if;

  response := private.record_command(context, recurrence.id, jsonb_build_object('recurrenceId', recurrence.id));
  insert into public.occurrence_resolutions (
    command_id, owner_id, number, recurrence_id, expected_on, state, entry_id, note, confirmed_on, confirmed
  ) values (
    context.command_id, context.owner_id,
    (select coalesce(max(previous.number), 0) + 1 from public.occurrence_resolutions previous
      where previous.owner_id = context.owner_id),
    recurrence.id, expected, resolution ->> 'state', entry.id, resolution ->> 'note',
    confirmed_on, confirmed.minor
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.occurrence_content(saved));
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

grant execute on function
  private.recurrence_terms_json(public.recurrence_versions), private.recurrence_terms(uuid), private.recurrence_end(uuid),
  private.month_day(date, integer), private.occurrence_dates(uuid, date), private.resolved_occurrences(uuid),
  private.resolution_json(public.occurrence_resolutions)
to authenticated, saldo_ledger;
grant execute on function
  private.require_same(jsonb, jsonb), private.recurrence_content(public.recurrence_versions),
  private.recurrence_end_content(public.recurrence_ends), private.occurrence_content(public.occurrence_resolutions),
  private.owned_recurrence(uuid, uuid), private.owned_account(uuid, uuid), private.optional_money(text, bigint)
to saldo_ledger;

select private.publish_command(command)
from unnest(array['save_recurrence', 'end_recurrence', 'resolve_occurrence']) command;
