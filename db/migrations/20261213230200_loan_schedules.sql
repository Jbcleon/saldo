-- Calendarios de créditos: lo que informó el acreedor. No escribe asientos, no calcula intereses y no supone condiciones.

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
  charges     bigint check (charges >= 0),
  primary key (schedule_id, number),
  check (num_nulls(principal, interest, charges) in (0, 3)),
  check (principal::numeric + interest + charges = total),
  foreign key (schedule_id, owner_id) references public.loan_schedules (command_id, owner_id)
);
create index loan_installments_owner on public.loan_installments (owner_id);

select private.protect_history(item)
from unnest(array['public.loan_schedules', 'public.loan_installments']::regclass[]) item;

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
          'charges', private.money_json(schedule.unit, item.charges)) end
      ) order by item.number)
      from public.loan_installments item where item.schedule_id = schedule.command_id
    )
  )
$$;

/*
 * Números de las cuotas pagadas. Todavía ninguna: declararlas depende de la operación contable que separa capital, interés y
 * cargos. Esa migración reemplaza esta función.
 */
create function private.settled_installments(account uuid) returns integer[]
language sql stable set search_path = ''
as $$ select '{}'::integer[] $$;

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
  insert into public.loan_installments (schedule_id, owner_id, number, due_on, total, principal, interest, charges)
  select saved.command_id, context.owner_id, private.read_integer(item -> 'number', 1, 600),
    private.read_date(item -> 'dueOn'), private.read_card_amount(item -> 'total', account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,principal}', 'null'), account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,interest}', 'null'), account.unit),
    private.read_card_amount(coalesce(item #> '{breakdown,charges}', 'null'), account.unit)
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
    select from unnest(private.settled_installments(account.id)) settled (number)
    where settled.number not in (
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

grant execute on function
  private.loan_schedule_json(public.loan_schedules), private.settled_installments(uuid)
to authenticated, saldo_ledger;

select private.publish_command('set_loan_schedule');
