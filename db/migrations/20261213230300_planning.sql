-- Lectura única de la planificación y comprobación de su historia.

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
            'expectedOn', done.expected_on, 'resolution', private.resolution_json(done.state, done.entry_id, done.note)
          ) order by done.expected_on), '[]')
          from resolved done where done.recurrence_id = recurrence.id)
      ) order by recurrence.recorded_at, recurrence.id), '[]')
      from public.recurrences recurrence
      cross join lateral (select private.recurrence_end(recurrence.id) as ends_on) ending
      -- Una que terminó solo importa si quedó algo por resolver.
      where ending.ends_on is null or ending.ends_on >= (overview ->> 'today')::date or exists (
        select from private.occurrence_dates(recurrence.id, ending.ends_on) pending (expected_on)
        where (recurrence.id, pending.expected_on) not in (select done.recurrence_id, done.expected_on from resolved done))
    ),
    'loans', (
      select coalesce(jsonb_agg(private.loan_schedule_json(schedule) || jsonb_build_object(
        'settled', private.settled_installments(schedule.account_id)
      ) order by schedule.account_id), '[]')
      from (
        select distinct on (reported.account_id) reported.* from public.loan_schedules reported
        order by reported.account_id, reported.version desc
      ) schedule
    ),
    'goals', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', current.goal_id) || private.goal_json(current) || jsonb_build_object('reserves', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'accountId', reserve.account_id, 'amount', private.money_json(reserve.unit, reserve.amount)
          ) order by reserve.account_id), '[]')
          from private.current_reserves(owner) reserve where reserve.goal_id = current.goal_id
        )) order by goal.recorded_at, goal.id), '[]')
      from private.current_goals(owner) current join public.goals goal on goal.id = current.goal_id
      where not current.archived
    )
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
    when 'save_recurrence' then exists (select from public.recurrence_versions v where v.command_id = command.id)
    when 'end_recurrence' then exists (select from public.recurrence_ends e where e.command_id = command.id)
    when 'resolve_occurrence' then exists (
      select from public.occurrence_resolutions r where r.command_id = command.id)
    when 'save_goal' then exists (select from public.goal_versions v where v.command_id = command.id)
    when 'set_reserve' then exists (select from public.goal_reserves r where r.command_id = command.id)
    when 'set_loan_schedule' then exists (select from public.loan_schedules s where s.command_id = command.id)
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
      select saved.command_id, 'set_reserve', private.reserve_content(saved), jsonb_build_object('goalId', saved.goal_id),
        account.product_kind in ('checking', 'demand', 'cash', 'savings', 'investment'),
        saved.version = row_number() over (partition by saved.goal_id, saved.account_id order by saved.version)
      from public.goal_reserves saved join public.accounts account on account.id = saved.account_id
      union all
      select saved.command_id, 'set_loan_schedule', private.loan_schedule_json(saved),
        jsonb_build_object('accountId', saved.account_id),
        account.product_kind in ('personal_loan', 'consumer_loan', 'mortgage'),
        saved.version = row_number() over (partition by saved.account_id order by saved.version)
      from public.loan_schedules saved join public.accounts account on account.id = saved.account_id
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
    where goal.archived and goal.goal_id in (
        select reserve.goal_id from private.current_reserves(owner.id) reserve)
      or not goal.archived and exists (
        select from private.current_goals(owner.id) other
        where not other.archived and other.goal_id <> goal.goal_id and lower(other.name) = lower(goal.name))
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una meta archivada tiene reservas o su nombre se repite';
  end if;
end
$$;

-- `verify_ledger` pasa a ser la lista de comprobaciones. Un módulo nuevo agrega la suya aquí y amplía `command_has_result`.
alter function private.verify_ledger() rename to verify_entries;

/* Recalcula toda la historia. Falla si algo guardado no corresponde al comando que lo creó. */
create function private.verify_ledger() returns void
language plpgsql stable set search_path = ''
as $$
begin
  perform private.verify_entries();
  perform private.verify_planning();
end
$$;
