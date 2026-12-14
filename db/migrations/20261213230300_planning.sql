-- Horizonte elegido, lectura única de la planificación y comprobación de su historia.

-- Una preferencia: cambia hasta cuándo se calcula, no lo que se debe. Rige la última versión.
create table public.planning_horizons (
  command_id  uuid primary key,
  owner_id    uuid not null references public.owners,
  version     integer not null check (version > 0),
  months      smallint not null check (months in (1, 3, 6, 12, 24)),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (owner_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
select private.protect_history('public.planning_horizons');

/* Un mes mientras la persona no elija otro. */
create function private.current_horizon(owner uuid) returns integer
language sql stable set search_path = ''
as $$
  select coalesce((
    select chosen.months from public.planning_horizons chosen where chosen.owner_id = owner
    order by chosen.version desc limit 1), 1)
$$;

create function private.set_planning_horizon(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  chosen smallint;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'horizon');
  context := private.begin_command(request -> 'idempotency', 'set_planning_horizon', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  chosen := private.read_integer(request -> 'horizon', 1, 24);
  response := private.record_command(context, context.owner_id, jsonb_build_object('horizon', chosen));
  insert into public.planning_horizons (command_id, owner_id, version, months)
  values (
    context.command_id, context.owner_id,
    (select coalesce(max(previous.version), 0) + 1 from public.planning_horizons previous
      where previous.owner_id = context.owner_id),
    chosen);
  perform private.require_same(request - 'idempotency', jsonb_build_object('horizon', chosen));
  return response;
exception
  when unique_violation then raise;
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;
grant execute on function private.current_horizon(uuid) to authenticated;
select private.publish_command('set_planning_horizon');

/*
 * Ingresos, gastos y pagos a créditos de los últimos 92 días que nadie ha vinculado con una ocurrencia ni una cuota. El importe
 * es lo que entró o salió, sin la comisión de quien transfiere: es lo que se compara con lo esperado.
 */
create function private.unlinked_movements(owner uuid, today date) returns jsonb
language sql stable set search_path = ''
as $$
  with linked as materialized (
    select resolved.entry_id from private.resolved_occurrences(owner) resolved where resolved.state = 'settled'
    union all
    select unnest(settled.entry_ids) from private.settled_installments(owner) settled
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'entryId', entry.id, 'kind', entry.kind, 'accountId', account.id, 'occurredOn', entry.occurred_on,
    'description', entry.description, 'amount', private.money_json(moved.amount ->> 'unit', (moved.amount ->> 'minor')::numeric)
  ) order by entry.occurred_on desc, entry.number desc), '[]')
  from public.journal_entries entry
  cross join lateral (
    select coalesce(entry.intent ->> 'toAccountId', entry.intent ->> 'accountId')::uuid as account_id,
      coalesce(entry.intent -> 'amountOut', entry.intent -> 'amount') as amount
  ) moved
  join public.accounts account on account.id = moved.account_id
  where entry.owner_id = owner and entry.kind in ('income', 'expense', 'debt_payment')
    and entry.occurred_on between today - 92 and today
    and (entry.kind <> 'debt_payment' or account.product_kind <> 'credit_card')
    and not exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id)
    and not exists (select from linked where linked.entry_id = entry.id)
$$;
grant execute on function private.unlinked_movements(uuid, date) to authenticated;

/*
 * Todo lo que se necesita para calcular lo reservado, lo comprometido y lo libre. Es una sola consulta, así que sus partes ven
 * la misma instantánea: un pago registrado mientras se lee aparece en todas o en ninguna.
 */
create function public.planning_basis(request jsonb default '{}') returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
  overview jsonb;
begin
  perform private.require_owner();
  overview := public.overview_basis('{}');
  return jsonb_build_object(
    'overview', overview,
    'horizon', private.current_horizon(owner),
    'cards', public.card_basis('{"accountId": null}'),
    'recurrences', (
      with resolved as materialized (select * from private.resolved_occurrences(owner))
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', recurrence.id,
        'versions', (
          select jsonb_agg(private.recurrence_terms_json(terms) order by terms.starts_on)
          from private.recurrence_terms(recurrence.id) terms),
        'endsOn', ending.ends_on,
        'resolved', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'expectedOn', done.expected_on, 'resolution', private.resolution_json(done)
          ) order by done.expected_on), '[]')
          from resolved done where done.recurrence_id = recurrence.id)
      ) order by recurrence.recorded_at, recurrence.id), '[]')
      from public.recurrences recurrence
      cross join lateral (select private.recurrence_end(recurrence.id) as ends_on) ending
      -- Una que terminó solo importa si quedó algo por resolver.
      where ending.ends_on is null or ending.ends_on >= (overview ->> 'today')::date or exists (
        select from private.occurrence_dates(recurrence.id, ending.ends_on) pending (expected_on)
        where (recurrence.id, pending.expected_on) not in (
          select done.recurrence_id, done.expected_on from resolved done where done.state <> 'confirmed'))
    ),
    'loans', (
      select coalesce(jsonb_agg(private.loan_schedule_json(schedule) || jsonb_build_object(
        'settled', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'number', settled.number, 'entryIds', settled.entry_ids) order by settled.number), '[]')
          from private.settled_installments(owner) settled where settled.account_id = schedule.account_id)
      ) order by schedule.account_id), '[]')
      from private.current_schedules(owner) schedule
    ),
    'goals', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', current.goal_id) || private.goal_json(current)
          || jsonb_build_object('status', state.status, 'closedOn', state.closed_on, 'reserves', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'accountId', reserve.account_id, 'amount', private.money_json(reserve.unit, reserve.amount)
          ) order by reserve.account_id), '[]')
          from private.current_reserves(owner) reserve where reserve.goal_id = current.goal_id
        )) order by goal.recorded_at, goal.id), '[]')
      from private.current_goals(owner) current join public.goals goal on goal.id = current.goal_id
      cross join lateral private.goal_status(current.goal_id) state
    ),
    'movements', private.unlinked_movements(owner, (overview ->> 'today')::date)
  );
end
$$;
grant execute on function public.planning_basis(jsonb) to authenticated;

/* -------------------------------------------------- Comprobación */

/* Cada comando aceptado dejó algo escrito. */
create or replace function private.command_has_result(command private.commands) returns boolean
language sql stable set search_path = ''
as $$
  select case command.name
    when 'classify_entry' then exists (select from public.classifications c where c.command_id = command.id)
    when 'open_account' then exists (select from public.accounts a where a.command_id = command.id)
    when 'record_opening' then exists (select from public.journal_entries e where e.command_id = command.id)
      or exists (select from public.opening_declarations d where d.command_id = command.id)
    when 'close_account' then exists (
      select from public.accounts a
      where a.id::text = command.response ->> 'accountId' and a.owner_id = command.owner_id and a.closed_on is not null)
    when 'set_card_terms' then exists (select from public.card_terms t where t.command_id = command.id)
    when 'record_statement' then exists (select from public.card_statements s where s.command_id = command.id)
    when 'set_installment_plan' then exists (select from public.installment_plans p where p.command_id = command.id)
    when 'answer_closing_payment' then exists (
      select from public.closing_payment_answers a where a.command_id = command.id)
    when 'save_recurrence' then exists (select from public.recurrence_versions v where v.command_id = command.id)
    when 'end_recurrence' then exists (select from public.recurrence_ends e where e.command_id = command.id)
    when 'resolve_occurrence' then exists (
      select from public.occurrence_resolutions r where r.command_id = command.id)
    when 'save_goal' then exists (select from public.goal_versions v where v.command_id = command.id)
    when 'set_goal_status' then exists (select from public.goal_statuses s where s.command_id = command.id)
    when 'set_reserve' then exists (select from public.goal_reserves r where r.command_id = command.id)
    when 'set_loan_schedule' then exists (select from public.loan_schedules s where s.command_id = command.id)
    when 'settle_loan_installment' then exists (
      select from public.loan_settlements s where s.command_id = command.id)
    when 'set_planning_horizon' then exists (select from public.planning_horizons h where h.command_id = command.id)
    else exists (select from public.journal_entries e where e.command_id = command.id)
  end
$$;

/*
 * Lo guardado reproduce la huella y la respuesta de su comando, las versiones no tienen saltos y se cumplen las reglas que
 * ninguna restricción de tabla ve.
 */
create function private.verify_planning() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if exists (
    select from (
      select saved.command_id, 'save_recurrence' as name, private.recurrence_content(saved) as content,
        jsonb_build_object('recurrenceId', saved.recurrence_id) as response,
        recurrence.kind = 'expense' or account.product_kind <> 'credit_card' as valid,
        saved.version = row_number() over (partition by saved.recurrence_id order by saved.version) as ordered
      from public.recurrence_versions saved
      join public.recurrences recurrence on recurrence.id = saved.recurrence_id
      join public.accounts account on account.id = saved.account_id
      union all
      select saved.command_id, 'end_recurrence', private.recurrence_end_content(saved),
        jsonb_build_object('recurrenceId', saved.recurrence_id), true,
        saved.version = row_number() over (partition by saved.recurrence_id order by saved.version)
      from public.recurrence_ends saved
      union all
      select saved.command_id, 'resolve_occurrence', private.occurrence_content(saved),
        jsonb_build_object('recurrenceId', saved.recurrence_id),
        entry.id is null or entry.kind = recurrence.kind,
        saved.number = row_number() over (partition by saved.owner_id order by saved.number)
      from public.occurrence_resolutions saved
      join public.recurrences recurrence on recurrence.id = saved.recurrence_id
      left join public.journal_entries entry on entry.id = saved.entry_id
      union all
      select saved.command_id, 'save_goal', private.goal_content(saved), jsonb_build_object('goalId', saved.goal_id),
        covered.id is null or covered.class = 'liability',
        saved.version = row_number() over (partition by saved.goal_id order by saved.version)
      from public.goal_versions saved left join public.accounts covered on covered.id = saved.covers_account_id
      union all
      select saved.command_id, 'set_goal_status', private.goal_status_content(saved),
        jsonb_build_object('goalId', saved.goal_id),
        saved.closed_on is not distinct from case saved.status
          when 'active' then null
          when lag(saved.status) over history then lag(saved.closed_on) over history
          else (saved.recorded_at at time zone 'America/Santiago')::date
        end,
        saved.version = row_number() over history
      from public.goal_statuses saved
      window history as (partition by saved.goal_id order by saved.version)
      union all
      -- Una reserva la fijó la persona, o la liberó el cierre de su meta.
      select saved.command_id, case when closing.command_id is null then 'set_reserve' else 'set_goal_status' end,
        case when closing.command_id is null then private.reserve_content(saved) else private.goal_status_content(closing) end,
        jsonb_build_object('goalId', saved.goal_id),
        account.product_kind in ('checking', 'demand', 'cash', 'savings', 'investment') and case
          when closing.command_id is null then saved.status_version = 0 or exists (
            select from public.goal_statuses opened
            where (opened.goal_id, opened.version, opened.status) = (saved.goal_id, saved.status_version, 'active'))
          else saved.amount = 0 and closing.status <> 'active'
            and (closing.goal_id, closing.version) = (saved.goal_id, saved.status_version)
        end,
        saved.version = row_number() over history
          and saved.status_version >= lag(saved.status_version, 1, 0) over history
      from public.goal_reserves saved
      join public.accounts account on account.id = saved.account_id
      left join public.goal_statuses closing on closing.command_id = saved.command_id
      window history as (partition by saved.goal_id, saved.account_id order by saved.version)
      union all
      select saved.command_id, 'set_loan_schedule', private.loan_schedule_json(saved),
        jsonb_build_object('accountId', saved.account_id),
        account.product_kind in ('personal_loan', 'consumer_loan', 'mortgage'),
        saved.version = row_number() over (partition by saved.account_id order by saved.version)
      from public.loan_schedules saved join public.accounts account on account.id = saved.account_id
      union all
      select saved.command_id, 'settle_loan_installment', private.settlement_content(saved),
        jsonb_build_object('accountId', saved.account_id),
        not exists (
          select from public.loan_settlement_entries item join public.journal_entries entry on entry.id = item.entry_id
          where item.settlement_id = saved.command_id
            and private.is_payment_to(entry, saved.account_id) is not true),
        saved.version = row_number() over (partition by saved.account_id, saved.number order by saved.version)
      from public.loan_settlements saved
      union all
      select saved.command_id, 'set_planning_horizon', jsonb_build_object('horizon', saved.months),
        jsonb_build_object('horizon', saved.months), true,
        saved.version = row_number() over (partition by saved.owner_id order by saved.version)
      from public.planning_horizons saved
    ) saved
    join private.commands command on command.id = saved.command_id
    where saved.valid is not true or saved.ordered is not true or command.name <> saved.name
      or command.response <> '{"outcome": "created"}' || saved.response
      or command.content_hash <> private.content_hash(saved.name, saved.content)
  ) then
    raise exception using errcode = 'data_corrupted', message = 'los datos de planificación no corresponden a su comando';
  end if;

  -- Una recurrencia y una meta nacen con su primera versión, del mismo comando.
  if exists (
    select from public.recurrences recurrence where not exists (
      select from public.recurrence_versions first
      where first.recurrence_id = recurrence.id and first.version = 1 and first.command_id = recurrence.command_id)
    union all
    select from public.goals goal where not exists (
      select from public.goal_versions first
      where first.goal_id = goal.id and first.version = 1 and first.command_id = goal.command_id)
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una recurrencia o una meta no tiene su primera versión';
  end if;

  if exists (
    select from public.owners owner
    cross join lateral private.current_goals(owner.id) goal
    where case (private.goal_status(goal.goal_id)).status
      when 'active' then exists (
        select from private.current_goals(owner.id) other
        where other.goal_id <> goal.goal_id and lower(other.name) = lower(goal.name)
          and (private.goal_status(other.goal_id)).status = 'active')
      else goal.goal_id in (select reserve.goal_id from private.current_reserves(owner.id) reserve)
    end
    union all
    -- Cada cierre dejó la meta sin reservas, aunque después se haya reactivado.
    select from public.goal_statuses closing
    where closing.status <> 'active' and exists (
      select from (
        select distinct on (reserve.account_id) reserve.amount from public.goal_reserves reserve
        where reserve.goal_id = closing.goal_id and reserve.status_version <= closing.version
        order by reserve.account_id, reserve.version desc
      ) left_over
      where left_over.amount > 0)
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una meta cerrada tiene reservas o su nombre se repite';
  end if;

  -- Una cuota pagada está en el calendario vigente y un asiento respalda una sola.
  if exists (
    select from public.owners owner
    cross join lateral private.settled_installments(owner.id) settled
    where not exists (
        select from private.current_schedules(owner.id) schedule
        join public.loan_installments installment on installment.schedule_id = schedule.command_id
        where schedule.account_id = settled.account_id and installment.number = settled.number)
      or exists (
        select from private.settled_installments(owner.id) other
        where other.entry_ids && settled.entry_ids
          and (other.account_id, other.number) <> (settled.account_id, settled.number))
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una cuota pagada no corresponde a su calendario';
  end if;
end
$$;

/* Recalcula toda la historia. Falla si algo guardado no corresponde al comando que lo creó. */
create or replace function private.verify_ledger() returns void
language plpgsql stable set search_path = ''
as $$
begin
  perform private.verify_entries();
  perform private.verify_closing_payments();
  perform private.verify_planning();
end
$$;
