-- Tarjetas de crédito: lo que informa el emisor y en cuántas cuotas se cobra cada compra. Nada de esto escribe asientos.
-- Las tres tablas solo crecen: cada cambio es una versión nueva y las anteriores quedan como historial.

create table public.card_terms (
  command_id     uuid primary key,
  owner_id       uuid not null references public.owners,
  account_id     uuid not null,
  unit           text not null,
  version        integer not null check (version > 0),
  effective_from date not null,
  credit_limit   bigint check (credit_limit >= 0),
  closing_day    smallint check (closing_day between 1 and 31),
  due_day        smallint check (due_day between 1 and 31),
  recorded_at    timestamptz not null default clock_timestamp(),
  unique (account_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index card_terms_owner on public.card_terms (owner_id);

create table public.card_statements (
  id          uuid primary key,
  command_id  uuid not null unique,
  owner_id    uuid not null references public.owners,
  account_id  uuid not null,
  unit        text not null,
  version     integer not null check (version > 0),
  closing_on  date not null,
  due_on      date not null check (due_on > closing_on),
  total       bigint not null check (total >= 0),
  minimum     bigint check (minimum between 0 and total),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (account_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index card_statements_owner on public.card_statements (owner_id);

create table public.installment_plans (
  command_id       uuid primary key,
  owner_id         uuid not null references public.owners,
  entry_id         uuid not null,
  version          integer not null check (version > 0),
  count            smallint not null check (count between 1 and 60),
  first_closing_on date not null,
  recorded_at      timestamptz not null default clock_timestamp(),
  unique (entry_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id)
);
create index installment_plans_owner on public.installment_plans (owner_id);

do $$
declare
  item text;
begin
  foreach item in array array['public.card_terms', 'public.card_statements', 'public.installment_plans'] loop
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
  end loop;
end
$$;

/* -------------------------------------------------- Comandos */

/* Entero escrito de una sola forma: `2.0` es el mismo número, pero no reproduciría la huella. */
create function private.read_integer(value jsonb, smallest integer, largest integer) returns integer
language plpgsql immutable set search_path = ''
as $$
begin
  if value is null or jsonb_typeof(value) <> 'number' or (value #>> '{}') !~ '^(0|[1-9]\d{0,8})$'
    or (value #>> '{}')::integer not between smallest and largest then
    perform private.fail('invalid_input', 'integer');
  end if;
  return (value #>> '{}')::integer;
end
$$;

/* Importe no negativo en la unidad de la tarjeta, o null si no se conoce. */
create function private.read_card_amount(value jsonb, unit text) returns bigint
language plpgsql stable set search_path = ''
as $$
declare
  amount private.money;
begin
  if value = 'null' then
    return null;
  end if;
  amount := private.read_money(value);
  if amount.unit <> unit then
    perform private.fail('unit_mismatch');
  elsif amount.minor < 0 then
    perform private.fail('invalid_input', 'must_not_be_negative');
  end if;
  return amount.minor;
end
$$;

create function private.card_account(owner uuid, account uuid) returns public.accounts
language plpgsql stable set search_path = ''
as $$
declare
  result public.accounts;
begin
  select * into result from public.accounts owned
  where owned.id = account and owned.owner_id = owner and owned.product_kind is not null;
  if not found then
    perform private.fail('not_found', 'account');
  elsif result.product_kind <> 'credit_card' then
    perform private.fail('invalid_input', 'not_a_card');
  end if;
  return result;
end
$$;

/* Producto de un gasto: `credit_card` si la compra se hizo con tarjeta. */
create function private.card_of(entry uuid) returns text
language sql stable set search_path = ''
as $$
  select min(account.product_kind) from public.journal_entries expense
  join public.postings posting on posting.entry_id = expense.id
  join public.accounts account on account.id = posting.account_id
  where expense.id = entry and expense.kind = 'expense'
$$;

create function private.set_card_terms(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  card public.accounts;
  effective_from date;
  credit_limit bigint;
  closing_day integer;
  due_day integer;
  response jsonb;
begin
  perform private.require_keys(
    request, 'idempotency', 'accountId', 'effectiveFrom', 'creditLimit', 'closingDay', 'dueDay');
  context := private.begin_command(request -> 'idempotency', 'set_card_terms', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  card := private.card_account(context.owner_id, private.read_uuid(request -> 'accountId'));
  if card.closed_on is not null then
    perform private.fail('account_closed');
  end if;
  effective_from := private.read_date(request -> 'effectiveFrom');
  credit_limit := private.read_card_amount(request -> 'creditLimit', card.unit);
  if request -> 'closingDay' <> 'null' then
    closing_day := private.read_integer(request -> 'closingDay', 1, 31);
  end if;
  if request -> 'dueDay' <> 'null' then
    due_day := private.read_integer(request -> 'dueDay', 1, 31);
  end if;

  response := private.record_command(context, card.id, jsonb_build_object('accountId', card.id));
  insert into public.card_terms (
    command_id, owner_id, account_id, unit, version, effective_from, credit_limit, closing_day, due_day
  ) values (
    context.command_id, context.owner_id, card.id, card.unit,
    (select coalesce(max(previous.version), 0) + 1 from public.card_terms previous where previous.account_id = card.id),
    effective_from, credit_limit, closing_day, due_day
  );
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Evidencia del emisor. También de una tarjeta cerrada: el último estado suele llegar después. */
create function private.record_statement(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  card public.accounts;
  statement uuid := gen_random_uuid();
  total bigint;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId', 'closingOn', 'dueOn', 'total', 'minimum');
  context := private.begin_command(request -> 'idempotency', 'record_statement', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  card := private.card_account(context.owner_id, private.read_uuid(request -> 'accountId'));
  total := private.read_card_amount(request -> 'total', card.unit);

  response := private.record_command(context, statement, jsonb_build_object('statementId', statement));
  -- Las restricciones de la tabla comparan las fechas y el mínimo.
  insert into public.card_statements (
    id, command_id, owner_id, account_id, unit, version, closing_on, due_on, total, minimum
  ) values (
    statement, context.command_id, context.owner_id, card.id, card.unit,
    (select coalesce(max(previous.version), 0) + 1 from public.card_statements previous
      where previous.account_id = card.id),
    private.read_date(request -> 'closingOn'), private.read_date(request -> 'dueOn'), total,
    private.read_card_amount(request -> 'minimum', card.unit)
  );
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.set_installment_plan(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  purchase public.journal_entries;
  first_closing date;
  installments integer;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'entryId', 'count', 'interest', 'firstClosingOn');
  context := private.begin_command(request -> 'idempotency', 'set_installment_plan', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  perform private.read_text(request -> 'interest', '^none$');
  installments := private.read_integer(request -> 'count', 1, 60);
  first_closing := private.read_date(request -> 'firstClosingOn');
  select * into purchase from public.journal_entries owned
  where owned.id = private.read_uuid(request -> 'entryId') and owned.owner_id = context.owner_id;
  if not found then
    perform private.fail('not_found', 'entry');
  elsif private.card_of(purchase.id) is distinct from 'credit_card' then
    perform private.fail('invalid_input', 'not_a_card_purchase');
  elsif exists (select from public.journal_entries reversal where reversal.reverses_id = purchase.id) then
    perform private.fail('already_reversed');
  elsif first_closing < purchase.posted_on then
    perform private.fail('invalid_input', 'first_closing_on');
  end if;

  response := private.record_command(context, purchase.id, jsonb_build_object('entryId', purchase.id));
  insert into public.installment_plans (command_id, owner_id, entry_id, version, count, first_closing_on)
  select context.command_id, context.owner_id, purchase.id, coalesce(max(previous.version), 0) + 1, installments,
    first_closing
  from public.installment_plans previous where previous.entry_id = purchase.id;
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* -------------------------------------------------- Lectura */

/* Importe que puede no conocerse. */
create function private.optional_money(unit text, minor bigint) returns jsonb
language sql stable set search_path = ''
as $$ select case when minor is not null then private.money_json(unit, minor) end $$;

/*
 * Movimientos respecto de un cierre, por fecha de contabilización. Una reversión cuenta en su propia fecha; un pago
 * revertido deja de ser un pago, aunque ambos sean posteriores al cierre.
 */
create function private.since_closing(card uuid, closing_on date) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'quantityAtClosing', private.money_json(
      account.unit, coalesce(sum(posting.amount) filter (where entry.posted_on <= since_closing.closing_on), 0)),
    'payments', private.money_json(account.unit, coalesce(sum(posting.amount) filter (
      where entry.posted_on > since_closing.closing_on and entry.kind = 'debt_payment' and not exists (
        select from public.journal_entries reversal where reversal.reverses_id = entry.id)), 0))
  )
  from public.accounts account
  left join public.postings posting on posting.account_id = account.id
  left join public.journal_entries entry on entry.id = posting.entry_id
  where account.id = card
  group by account.unit
$$;

/*
 * Plan vigente de cada compra no revertida, si es de más de una cuota. Incluye los ya terminados: si falta registrar
 * estados de cuenta, sus cuotas todavía cuentan como no facturadas.
 */
create function private.plans_of(card uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'entryId', entry.id, 'description', entry.description, 'occurredOn', entry.occurred_on,
    'postedOn', entry.posted_on, 'amount', private.money_json(movement.unit, movement.amount),
    'refunded', refunded.amount > 0, 'count', plan.count, 'firstClosingOn', plan.first_closing_on
  ) order by entry.posted_on, entry.number), '[]')
  from (
    select distinct on (versions.entry_id) versions.* from public.installment_plans versions
    order by versions.entry_id, versions.version desc
  ) plan
  join public.journal_entries entry on entry.id = plan.entry_id
  cross join lateral private.movement_of(entry.id) movement
  cross join lateral private.refunded_of(entry.id) refunded
  where plan.count > 1
    and exists (select from public.postings posting where posting.entry_id = entry.id and posting.account_id = card)
    and not exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id)
$$;

/* Una tarjeta o todas, también las cerradas, en una sola instantánea. */
create function public.card_basis(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  today date := (now() at time zone 'America/Santiago')::date;
  wanted uuid := (request ->> 'accountId')::uuid;
  ids uuid[];
  positions jsonb;
begin
  perform private.require_owner();
  ids := array(
    select account.id from public.accounts account
    where account.product_kind = 'credit_card' and (wanted is null or account.id = wanted)
    order by account.created_at, account.id
  );
  if wanted is not null and cardinality(ids) = 0 then
    perform private.fail('not_found');
  end if;
  positions := public.operation_basis(
    jsonb_build_object('accountIds', ids, 'quotesOn', today, 'relatedEntryId', null)) -> 'accounts';
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'today', today, 'account', positions -> (listed.place - 1)::integer, 'name', account.name,
      'institution', account.institution,
      'terms', (
        select jsonb_build_object(
          'effectiveFrom', terms.effective_from, 'creditLimit', private.optional_money(terms.unit, terms.credit_limit),
          'closingDay', terms.closing_day, 'dueDay', terms.due_day)
        from public.card_terms terms where terms.account_id = account.id and terms.effective_from <= today
        order by terms.effective_from desc, terms.version desc limit 1
      ),
      'statement', case when statement.id is not null then jsonb_build_object(
        'id', statement.id, 'closingOn', statement.closing_on, 'dueOn', statement.due_on,
        'total', private.money_json(statement.unit, statement.total),
        'minimum', private.optional_money(statement.unit, statement.minimum)) end,
      'sinceClosing', case when statement.id is not null
        then private.since_closing(account.id, statement.closing_on) end,
      'plans', private.plans_of(account.id)
    ) order by listed.place), '[]')
    from unnest(ids) with ordinality listed (id, place)
    join public.accounts account on account.id = listed.id
    left join lateral (
      select * from public.card_statements reported where reported.account_id = account.id
      order by reported.closing_on desc, reported.version desc limit 1
    ) statement on true
  );
end
$$;

/* -------------------------------------------------- Permisos */

grant execute on function
  private.read_integer(jsonb, integer, integer), private.read_card_amount(jsonb, text),
  private.card_account(uuid, uuid), private.card_of(uuid)
to saldo_ledger;
grant execute on function
  private.optional_money(text, bigint), private.since_closing(uuid, date), private.plans_of(uuid), public.card_basis(jsonb)
to authenticated;

grant create on schema private to saldo_ledger;
do $$
declare
  command text;
begin
  foreach command in array array['set_card_terms', 'record_statement', 'set_installment_plan'] loop
    execute format('grant execute on function private.%I(jsonb) to authenticated', command);
    execute format('alter function private.%I(jsonb) owner to saldo_ledger', command);
    execute format(
      'create function public.%1$I(request jsonb) returns jsonb language sql set search_path = ''''
         as $body$ select private.%1$I(request) $body$', command);
    execute format('grant execute on function public.%I(jsonb) to authenticated', command);
  end loop;
end
$$;
revoke create on schema private from saldo_ledger;
