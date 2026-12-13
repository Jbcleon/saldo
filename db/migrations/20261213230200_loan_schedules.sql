-- Calendarios de créditos, lo que informó el acreedor, y qué asientos pagaron cada cuota. No escribe asientos, no calcula
-- intereses y no supone condiciones.

create table public.loan_schedules (
  command_id  uuid primary key,
  owner_id    uuid not null references public.owners,
  account_id  uuid not null,
  unit        text not null,
  version     integer not null check (version > 0),
  as_of       date not null,
  source      text not null check (source in ('manual', 'issuer')),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (account_id, version),
  unique (command_id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index loan_schedules_owner on public.loan_schedules (owner_id);

create table public.loan_installments (
  schedule_id uuid not null,
  owner_id    uuid not null references public.owners,
  number      smallint not null check (number between 1 and 600),
  due_on      date not null,
  total       bigint not null check (total > 0),
  -- El desglose completo o nada: si el documento solo trae el total, no se deduce.
  principal   bigint check (principal >= 0),
  interest    bigint check (interest >= 0),
  fees        bigint check (fees >= 0),
  insurance   bigint check (insurance >= 0),
  primary key (schedule_id, number),
  check (num_nulls(principal, interest, fees, insurance) in (0, 4)),
  check (principal::numeric + interest + fees + insurance = total),
  foreign key (schedule_id, owner_id) references public.loan_schedules (command_id, owner_id)
);
create index loan_installments_owner on public.loan_installments (owner_id);

-- Qué asientos pagaron una cuota. Rige la última declaración; sin asientos, la cuota queda otra vez pendiente.
create table public.loan_settlements (
  command_id  uuid primary key,
  owner_id    uuid not null references public.owners,
  account_id  uuid not null,
  number      smallint not null check (number between 1 and 600),
  version     integer not null check (version > 0),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (account_id, number, version),
  unique (command_id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (account_id, owner_id) references public.accounts (id, owner_id)
);
create index loan_settlements_owner on public.loan_settlements (owner_id);

create table public.loan_settlement_entries (
  settlement_id uuid not null,
  owner_id      uuid not null references public.owners,
  position      smallint not null check (position between 1 and 5),
  entry_id      uuid not null,
  primary key (settlement_id, position),
  unique (settlement_id, entry_id),
  foreign key (settlement_id, owner_id) references public.loan_settlements (command_id, owner_id),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id)
);
create index loan_settlement_entries_owner on public.loan_settlement_entries (owner_id);
create index loan_settlement_entries_entry on public.loan_settlement_entries (entry_id, owner_id);

select private.protect_history(item) from unnest(array[
  'public.loan_schedules', 'public.loan_installments', 'public.loan_settlements', 'public.loan_settlement_entries'
]::regclass[]) item;

create function private.loan_schedule_json(schedule public.loan_schedules) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'accountId', schedule.account_id, 'asOf', schedule.as_of, 'source', schedule.source,
    'installments', (
      select jsonb_agg(jsonb_build_object(
        'number', item.number, 'dueOn', item.due_on, 'total', private.money_json(schedule.unit, item.total),
        'breakdown', case when item.principal is not null then jsonb_build_object(
          'principal', private.money_json(schedule.unit, item.principal),
          'interest', private.money_json(schedule.unit, item.interest),
          'fees', private.money_json(schedule.unit, item.fees),
          'insurance', private.money_json(schedule.unit, item.insurance)) end
      ) order by item.number)
      from public.loan_installments item where item.schedule_id = schedule.command_id
    )
  )
$$;

/* Cuotas pagadas hoy. Revertir cualquiera de sus asientos la deja pendiente. */
create function private.settled_installments(owner uuid)
returns table (account_id uuid, number smallint, entry_ids uuid[])
language sql stable set search_path = ''
as $$
  select latest.account_id, latest.number, paid.entry_ids
  from (
    select distinct on (declared.account_id, declared.number) declared.* from public.loan_settlements declared
    where declared.owner_id = owner
    order by declared.account_id, declared.number, declared.version desc
  ) latest
  cross join lateral (
    select array_agg(item.entry_id order by item.position) as entry_ids
    from public.loan_settlement_entries item where item.settlement_id = latest.command_id
  ) paid
  where paid.entry_ids is not null and not exists (
    select from public.journal_entries reversal where reversal.reverses_id = any (paid.entry_ids))
$$;

create function private.current_schedules(owner uuid) returns setof public.loan_schedules
language sql stable set search_path = ''
as $$
  select distinct on (reported.account_id) reported.* from public.loan_schedules reported
  where reported.owner_id = owner
  order by reported.account_id, reported.version desc
$$;

create function private.settlement_content(saved public.loan_settlements) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('accountId', saved.account_id, 'number', saved.number, 'entryIds', (
    select coalesce(jsonb_agg(item.entry_id order by item.position), '[]')
    from public.loan_settlement_entries item where item.settlement_id = saved.command_id))
$$;

/* Pago vigente o revertido que abonó a esta cuenta. */
create function private.is_payment_to(entry public.journal_entries, account uuid) returns boolean
language sql stable set search_path = ''
as $$ select entry.kind = 'debt_payment' and entry.intent ->> 'toAccountId' = account::text $$;

/* Reemplaza el calendario vigente, que se conserva. */
create function private.set_loan_schedule(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account public.accounts;
  saved public.loan_schedules;
  installments jsonb := request -> 'installments';
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId', 'asOf', 'source', 'installments');
  context := private.begin_command(request -> 'idempotency', 'set_loan_schedule', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  account := private.owned_account(context.owner_id, private.read_uuid(request -> 'accountId'));
  if account.closed_on is not null then
    perform private.fail('account_closed');
  elsif account.product_kind not in ('personal_loan', 'consumer_loan', 'mortgage') then
    perform private.fail('invalid_input', 'not_a_loan');
  end if;
  perform private.read_array(installments, 1, 600);

  response := private.record_command(context, account.id, jsonb_build_object('accountId', account.id));
  insert into public.loan_schedules (command_id, owner_id, account_id, unit, version, as_of, source)
  values (
    context.command_id, context.owner_id, account.id, account.unit,
    (select coalesce(max(previous.version), 0) + 1 from public.loan_schedules previous
      where previous.account_id = account.id),
    private.read_date(request -> 'asOf'), request ->> 'source'
  ) returning * into saved;
  insert into public.loan_installments (
    schedule_id, owner_id, number, due_on, total, principal, interest, fees, insurance)
  select saved.command_id, context.owner_id, private.read_integer(item -> 'number', 1, 600),
    private.read_date(item -> 'dueOn'), private.read_card_amount(item -> 'total', account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,principal}', 'null'), account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,interest}', 'null'), account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,fees}', 'null'), account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,insurance}', 'null'), account.unit)
  from jsonb_array_elements(installments) item;
  -- También exige que las cuotas vengan por número.
  perform private.require_same(request - 'idempotency', private.loan_schedule_json(saved));
  if exists (
    select from (
      select item.due_on <= lag(item.due_on) over (order by item.number) as unordered
      from public.loan_installments item where item.schedule_id = saved.command_id
    ) dates where dates.unordered
  ) then
    perform private.fail('invalid_input', 'unordered');
  elsif exists (
    select from private.settled_installments(context.owner_id) settled
    where settled.account_id = account.id and settled.number not in (
      select item.number from public.loan_installments item where item.schedule_id = saved.command_id)
  ) then
    perform private.fail('invalid_input', 'settled_installment');
  end if;
  return response;
exception
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Vincula una cuota con los pagos que la respaldan. No los registra ni compara importes. */
create function private.settle_loan_installment(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account public.accounts;
  entry public.journal_entries;
  saved public.loan_settlements;
  target smallint;
  item jsonb;
  entries uuid[] := '{}';
  current_entries uuid[];
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId', 'number', 'entryIds');
  context := private.begin_command(request -> 'idempotency', 'settle_loan_installment', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  account := private.owned_account(context.owner_id, private.read_uuid(request -> 'accountId'));
  target := private.read_integer(request -> 'number', 1, 600);
  if not exists (
    select from private.current_schedules(context.owner_id) schedule
    join public.loan_installments installment on installment.schedule_id = schedule.command_id
    where schedule.account_id = account.id and installment.number = target
  ) then
    perform private.fail('not_found', 'installment');
  end if;
  for item in select * from jsonb_array_elements(private.read_array(request -> 'entryIds', 0, 5)) loop
    select * into entry from public.journal_entries owned
    where owned.id = private.read_uuid(item) and owned.owner_id = context.owner_id;
    if not found then
      perform private.fail('not_found', 'entry');
    elsif exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id) then
      perform private.fail('already_reversed');
    elsif private.is_payment_to(entry, account.id) is not true then
      perform private.fail('invalid_input', 'not_a_payment');
    elsif exists (
      select from private.settled_installments(context.owner_id) other
      where entry.id = any (other.entry_ids) and (other.account_id, other.number) <> (account.id, target)
    ) then
      perform private.fail('invalid_input', 'already_linked');
    end if;
    entries := entries || entry.id;
  end loop;
  select settled.entry_ids into current_entries from private.settled_installments(context.owner_id) settled
  where settled.account_id = account.id and settled.number = target;
  -- Un segundo pago no reemplaza al primero sin que la persona lo decida.
  if cardinality(entries) > 0 and not (current_entries <@ entries and entries <@ current_entries) then
    perform private.fail('already_resolved', 'installment');
  end if;

  response := private.record_command(context, account.id, jsonb_build_object('accountId', account.id));
  insert into public.loan_settlements (command_id, owner_id, account_id, number, version)
  values (
    context.command_id, context.owner_id, account.id, target,
    (select coalesce(max(previous.version), 0) + 1 from public.loan_settlements previous
      where previous.account_id = account.id and previous.number = target)
  ) returning * into saved;
  insert into public.loan_settlement_entries (settlement_id, owner_id, position, entry_id)
  select saved.command_id, context.owner_id, listed.position, listed.entry_id
  from unnest(entries) with ordinality listed (entry_id, position);
  perform private.require_same(request - 'idempotency', private.settlement_content(saved));
  return response;
exception
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

grant execute on function
  private.loan_schedule_json(public.loan_schedules), private.settled_installments(uuid), private.current_schedules(uuid)
to authenticated, saldo_ledger;
grant execute on function
  private.settlement_content(public.loan_settlements), private.is_payment_to(public.journal_entries, uuid)
to saldo_ledger;

select private.publish_command(command) from unnest(array['set_loan_schedule', 'settle_loan_installment']) command;
