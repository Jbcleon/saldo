-- Comprobación de lo importado, al restaurar un respaldo o como control.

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
    when 'save_category_rule' then exists (select from public.category_rules r where r.command_id = command.id)
    else exists (select from public.journal_entries e where e.command_id = command.id)
  end
$$;

create function private.verify_imports() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if exists (
    select from public.import_batches batch
    cross join lateral (
      select coalesce(array_agg(record order by record.position), '{}') as records,
        coalesce(max(record.position), 0) = count(*) as ordered
      from public.import_records record where record.batch_id = batch.id
    ) saved
    where not saved.ordered or batch.content_hash <> private.import_hash(batch, saved.records)
  ) or exists (
    select from (
      select batch.number, row_number() over (partition by batch.owner_id order by batch.number) as expected
      from public.import_batches batch
    ) numbered where numbered.number <> numbered.expected
  ) then
    raise exception using errcode = 'data_corrupted', message = 'un documento importado no corresponde a su huella';
  end if;

  -- Cada decisión se tomó en orden y sobre un registro que la admitía.
  if exists (
    select from (
      select decision.*, row_number() over history as expected,
        max(decision.version) filter (where decision.action <> 'assign') over before as resolved_by
      from public.import_decisions decision
      window history as (partition by decision.record_id order by decision.version),
        before as (
          partition by decision.record_id order by decision.version rows between unbounded preceding and 1 preceding)
    ) decision
    join public.import_records record on record.id = decision.record_id
    left join public.import_decisions earlier
      on earlier.record_id = decision.record_id and earlier.version = decision.resolved_by
    left join public.accounts account on account.id = decision.account_id
    left join public.journal_entries entry on entry.id = decision.entry_id
    cross join lateral (
      select coalesce((
        select assigned.account_id from public.import_decisions assigned
        where assigned.record_id = record.id and assigned.action = 'assign' and assigned.version < decision.version
        order by assigned.version desc limit 1), record.account_id) as id
    ) held
    where decision.version <> decision.expected or (case decision.action
      when 'assign' then account.unit = record.unit and account.product_kind = any (record.products)
        and earlier.action is distinct from 'dismiss'
      when 'link' then record.content ->> 'type' = 'movement' and private.can_back(entry, held.id)
        and earlier.action is distinct from 'dismiss'
      when 'dismiss' then earlier.action is distinct from 'dismiss'
      else earlier.action in ('link', 'dismiss')
    end) is not true
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una decisión sobre un registro importado no es válida';
  end if;

  -- La situación se calcula una vez por propietario: por comando, restaurar tardaría minutos.
  if exists (
    with states as materialized (
      select found.* from public.owners owner cross join lateral private.record_states(owner.id) found
    )
    select from private.commands command
    left join public.import_records record on record.id = private.imported_record(command.reference)
      and record.owner_id = command.owner_id and record.connection_id = command.connection_id
    left join states on states.record_id = record.id
    left join public.journal_entries entry on entry.command_id = command.id
    left join public.card_statements statement on statement.command_id = command.id
    where private.imported_record(command.reference) is not null and command.source <> 'manual' and (
      states.attempt >= private.imported_attempt(command.reference) and case record.content ->> 'type'
        when 'movement' then command.name = 'post_journal_entry' and not exists (
          select from public.postings posting join public.accounts account on account.id = posting.account_id
          where posting.entry_id = entry.id and account.product_kind is not null and account.opened_on > entry.posted_on)
        else command.name = 'record_statement' and statement.account_id = states.account_id end
    ) is not true
  ) then
    raise exception using errcode = 'data_corrupted', message = 'un asiento importado no corresponde a su registro';
  end if;

  -- Ningún hecho se cuenta dos veces.
  if exists (
    select from public.owners owner
    cross join lateral private.record_states(owner.id) states
    join public.import_records record on record.id = states.record_id
    cross join lateral (
      select decision.action, decision.entry_id from public.import_decisions decision
      where decision.record_id = record.id and decision.action <> 'assign' order by decision.version desc limit 1
    ) last_decision
    where states.state = 'confirmed' and (last_decision.action = 'dismiss' or last_decision.action = 'link' and not exists (
      select from public.journal_entries reversal where reversal.reverses_id = last_decision.entry_id))
  ) or exists (
    select from public.owners owner
    cross join lateral private.record_states(owner.id) states
    join public.import_records record on record.id = states.record_id
    join public.import_batches batch on batch.id = record.batch_id
    where states.entry_id is not null
    group by batch.connection_id, batch.source_id, batch.document_key, states.account_id, states.entry_id
    having count(*) > 1
  ) or exists (
    select from public.owners owner
    cross join lateral private.record_states(owner.id) states
    join public.journal_entries entry on entry.id = states.entry_id
    where private.can_back(entry, states.account_id) is not true
  ) then
    raise exception using errcode = 'data_corrupted', message = 'un registro importado respalda más de un hecho';
  end if;

  if exists (
    select from (
      select saved as rule, row_number() over (partition by saved.rule_id order by saved.version) as expected,
        count(*) over (partition by saved.rule_id, saved.owner_id) = count(*) over (partition by saved.rule_id) as same_owner
      from public.category_rules saved
    ) numbered
    join private.commands command on command.id = (numbered.rule).command_id
    where (numbered.rule).version <> numbered.expected or not numbered.same_owner or command.name <> 'save_category_rule'
      or command.response <> jsonb_build_object('outcome', 'created', 'ruleId', (numbered.rule).rule_id)
      or command.content_hash <> private.content_hash('save_category_rule', private.rule_content(numbered.rule))
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una regla no corresponde a su comando';
  end if;

  if exists (
    select from (
      select link.version, row_number() over (
        partition by link.owner_id, link.institution_id, link.ref, link.unit order by link.version) as expected
      from public.source_links link
      union all
      select run.number, row_number() over (partition by run.connection_id order by run.number) from public.sync_runs run
    ) numbered where numbered.version <> numbered.expected
  ) then
    raise exception using errcode = 'data_corrupted', message = 'falta un vínculo o un turno de sincronización';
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
  perform private.verify_imports();
end
$$;
