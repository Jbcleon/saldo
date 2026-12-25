-- Un corte informa el saldo observado a una fecha, con ajuste patrimonial y trazabilidad del comando.
-- Se conserva el tipo contable de apertura para lectores anteriores: la contrapartida no es ingreso ni gasto.
-- La fecha y el saldo observado quedan en private.commands, ya incluido en respaldos y protegido contra reescrituras.

create index if not exists commands_balance_cuts on private.commands (owner_id, (response ->> 'accountId'))
  where name = 'record_balance_cut';

create function private.balance_through(account uuid, cut_on date, before_number integer) returns numeric
language sql stable set search_path = ''
as $$
  select coalesce(sum(posting.amount), 0)
  from public.postings posting
  join public.journal_entries entry on entry.id = posting.entry_id
  where posting.account_id = account and entry.number < before_number and entry.posted_on <= cut_on
$$;

create function private.current_balance_cuts(owner uuid) returns table (account_id uuid, cut_on date)
language sql stable set search_path = ''
as $$
  select (command.response ->> 'accountId')::uuid, max((command.response ->> 'through')::date)
  from private.commands command
  where command.owner_id = owner and command.name = 'record_balance_cut'
    and not exists (
      select from public.journal_entries reversal
      where reversal.owner_id = owner and reversal.reverses_id::text = command.response ->> 'entryId'
    )
  group by command.response ->> 'accountId'
$$;

create function private.list_balance_cuts(request jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
begin
  perform private.require_keys(request, variadic array[]::text[]);
  if owner is null then
    perform private.fail('unauthenticated');
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'accountId', cut.account_id, 'through', cut.cut_on) order by cut.account_id), '[]')
    from private.current_balance_cuts(owner) cut
  );
end
$$;

create function private.balance_cut_result(response jsonb) returns jsonb
language sql immutable set search_path = ''
as $$ select response - array['balance', 'beforeNumber'] $$;

create function private.record_balance_cut(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account private.account_state;
  product public.accounts;
  through_date date;
  observed private.money;
  difference private.money;
  next_number integer;
  adjustment uuid;
  built private.built_entry;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId', 'through', 'balance');
  context := private.begin_command(request -> 'idempotency', 'record_balance_cut', request - 'idempotency');
  if context.source <> 'manual' or context.connection_id is not null then
    perform private.fail('invalid_input', 'balance_cut_source');
  elsif context.replay is not null then
    return private.balance_cut_result(context.replay);
  end if;
  next_number := private.next_number(context.owner_id);
  account := private.load_account(context.owner_id, private.read_uuid(request -> 'accountId'), next_number, false);
  select * into strict product from public.accounts owned where owned.id = account.id;
  through_date := private.read_date(request -> 'through');
  observed := private.read_money(request -> 'balance');
  if context.base_unit <> 'CLP' or account.unit <> 'CLP' or observed.unit <> 'CLP' then
    perform private.fail('unit_mismatch', 'balance_cut');
  elsif product.product_kind not in ('checking', 'demand', 'savings', 'cash') then
    perform private.fail('invalid_input', 'balance_cut_product');
  elsif not account.opening_known then
    perform private.fail('balance_unknown');
  elsif through_date < product.opened_on or exists (
    select from private.current_balance_cuts(context.owner_id) previous
    where previous.account_id = account.id and previous.cut_on > through_date
  ) then
    perform private.fail('invalid_input', 'balance_cut_order');
  elsif through_date > (now() at time zone 'America/Santiago')::date then
    perform private.fail('invalid_input', 'balance_cut_future');
  end if;
  perform private.require_same(request - 'idempotency', jsonb_build_object(
    'accountId', account.id, 'through', through_date, 'balance', private.money_json(observed.unit, observed.minor)));
  difference := row('CLP', private.in_range(observed.minor - private.balance_through(
    account.id, through_date, next_number)))::private.money;
  if difference.minor <> 0 then
    adjustment := gen_random_uuid();
    built := private.build_opening(account, 'CLP', through_date, difference, null, false);
    perform private.check_positions(built);
  end if;

  response := private.record_command(context, account.id, jsonb_build_object(
    'accountId', account.id, 'through', through_date, 'entryId', adjustment, 'balance',
    private.money_json(observed.unit, observed.minor), 'beforeNumber', next_number));
  if adjustment is not null then
    perform private.insert_entry(context, adjustment, next_number, 'opening', through_date, through_date,
      'Ajuste de saldo de corte', null, null, null, built);
  end if;
  return private.balance_cut_result(response);
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

-- Las operaciones insertadas antes de este despliegue quedan legibles. El nuevo campo de importación es optativo.
create or replace function public.import_basis(request jsonb default '{}') returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
  result jsonb;
begin
  perform private.require_owner();
  with records as materialized (
    select record, states.account_id, states.state, states.entry_id, states.review_id
    from private.import_states() states join public.import_records record on record.id = states.record_id
  ), pending as materialized (
    select records.*, batch from records join public.import_batches batch on batch.id = (records.record).batch_id
    where records.state = 'pending' order by batch.number, (records.record).position limit 500
  ), movements as (
    select pending.account_id, ((pending.record).content #>> '{movement,occurredOn}')::date as occurred_on,
      ((pending.record).content #>> '{movement,postedOn}')::date as posted_on
    from pending where (pending.record).content ->> 'type' = 'movement'
  ), span as (
    select min(movements.occurred_on) - 10 as first_day, max(movements.posted_on) + 10 as last_day from movements
  ), touched as (
    select distinct entry.id from public.journal_entries entry
    join public.postings posting on posting.entry_id = entry.id
    cross join span
    where posting.account_id in (select movements.account_id from movements)
      and entry.kind not in ('opening', 'reversal')
      and ((entry.posted_on >= span.first_day and entry.occurred_on <= span.last_day)
        or entry.id in (select plan.entry_id from private.current_plans() plan))
      and not exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id)
  ), backing as (
    select records.entry_id, jsonb_agg(jsonb_build_object(
      'batchId', batch.id, 'sourceId', batch.source_id, 'accountId', records.account_id
    ) order by (records.record).id) as evidence
    from records join public.import_batches batch on batch.id = (records.record).batch_id
    where records.entry_id is not null group by records.entry_id
  ), counted as (
    select (records.record).batch_id, jsonb_build_object(
      'pending', count(*) filter (where records.state = 'pending'),
      'confirmed', count(*) filter (where records.state = 'confirmed'),
      'linked', count(*) filter (where records.state = 'linked'),
      'dismissed', count(*) filter (where records.state = 'dismissed')) as totals
    from records group by (records.record).batch_id
  )
  select jsonb_build_object(
    'today', (now() at time zone 'America/Santiago')::date,
    'connections', (
      select coalesce(jsonb_agg(private.connection_json(connection) order by connection.created_at, connection.id), '[]')
      from public.connections connection
      where connection.provider is not null and connection.revoked_at is null),
    'batches', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', batch.id, 'connectionId', batch.connection_id, 'institutionId', batch.institution_id,
        'sourceId', batch.source_id, 'name', batch.name, 'receivedAt', private.instant(batch.recorded_at),
        'notices', batch.notices,
        'records', coalesce(counted.totals, '{"pending": 0, "confirmed": 0, "linked": 0, "dismissed": 0}')
      ) order by batch.number desc), '[]')
      from (select * from public.import_batches received order by received.number desc limit 50) batch
      left join counted on counted.batch_id = batch.id),
    'pending', (
      select coalesce(jsonb_agg(private.import_record_json(
        pending.record, pending.batch, pending.account_id, pending.state, pending.entry_id, pending.review_id)
        order by (pending.batch).number, (pending.record).position), '[]') from pending),
    'pendingCount', (select count(*) from records where records.state = 'pending'),
    'entries', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'entryId', entry.id, 'kind', entry.kind, 'occurredOn', entry.occurred_on, 'postedOn', entry.posted_on,
        'description', entry.description, 'installments', plan.count,
        'legs', (
          select jsonb_agg(jsonb_build_object('accountId', leg.account_id, 'amount', private.money_json(leg.unit, leg.amount))
            order by leg.place)
          from (
            select posting.account_id, posting.unit, sum(posting.amount) as amount, min(posting.position) as place
            from public.postings posting join public.accounts account on account.id = posting.account_id
            where posting.entry_id = entry.id and account.product_kind is not null
            group by posting.account_id, posting.unit
          ) leg),
        'evidence', coalesce(backing.evidence, '[]')
      ) order by entry.occurred_on, entry.number), '[]')
      from touched join public.journal_entries entry on entry.id = touched.id
      left join private.current_plans() plan on plan.entry_id = entry.id
      left join backing on backing.entry_id = entry.id),
    'accounts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'accountId', account.id, 'productKind', account.product_kind, 'unit', account.unit, 'openedOn', account.opened_on,
        'status', case when account.closed_on is null then 'open' else 'closed' end
      ) order by account.created_at, account.id), '[]')
      from public.accounts account where account.product_kind is not null),
    'links', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'institutionId', link.institution_id, 'ref', link.ref, 'unit', link.unit, 'accountId', link.account_id
      ) order by link.institution_id, link.ref, link.unit), '[]')
      from private.current_links(owner) link),
    'rules', private.current_rules(owner)
  ) into result;
  if request -> 'balanceCuts' = 'true' then
    return result || jsonb_build_object('balanceCuts', private.list_balance_cuts('{}'));
  end if;
  return result;
end
$$;

revoke all on function private.list_balance_cuts(jsonb), private.record_balance_cut(jsonb)
from public, anon, service_role;
select private.publish_command('record_balance_cut');

-- La lectura publica únicamente la fecha de corte de las cuentas del propietario.
select private.publish_command('list_balance_cuts');

revoke all on function
  private.current_balance_cuts(uuid), private.balance_through(uuid, date, integer),
  private.balance_cut_result(jsonb), public.list_balance_cuts(jsonb),
  public.record_balance_cut(jsonb), public.import_basis(jsonb)
from public, anon, service_role;
grant execute on function
  private.current_balance_cuts(uuid), private.balance_through(uuid, date, integer), private.balance_cut_result(jsonb)
to saldo_ledger;
grant execute on function
  public.list_balance_cuts(jsonb), public.record_balance_cut(jsonb), public.import_basis(jsonb)
to authenticated;

create or replace function private.check_import(context private.command_context, content jsonb) returns void
language plpgsql stable set search_path = ''
as $$
declare
  target uuid := private.imported_record(context.reference);
  operation jsonb := coalesce(content -> 'intent', content);
  current record;
begin
  if target is null or context.source = 'manual' then
    return;
  end if;
  select states.*, record.content ->> 'type' as type, (record.content #>> '{movement,postedOn}')::date as bank_posted_on into current
  from private.record_states(context.owner_id, array[target]) states
  join public.import_records record on record.id = states.record_id and record.connection_id = context.connection_id;
  if current.state in ('pending', 'confirmed') is not true
    or current.attempt <> private.imported_attempt(context.reference) then
    perform private.fail('already_resolved', 'record');
  elsif (current.type = 'statement') <> (context.name = 'record_statement')
    or context.name not in ('post_journal_entry', 'enqueue_review', 'record_statement') then
    perform private.fail('invalid_input', 'record');
  elsif (current.account_id::text in (
    operation ->> 'accountId', operation ->> 'fromAccountId', operation ->> 'toAccountId')) is not true then
    perform private.fail('invalid_input', 'account');
  -- Un aviso del buzón en el día de corte ya está incluido. La fecha original no se puede mover para eludirlo.
  elsif context.source = 'email' and current.type = 'movement' and current.state = 'pending' and exists (
    select from private.current_balance_cuts(context.owner_id) cut
    where cut.account_id::text in (operation ->> 'accountId', operation ->> 'fromAccountId', operation ->> 'toAccountId')
      and least(current.bank_posted_on, (content ->> 'postedOn')::date) <= cut.cut_on
  ) then
    perform private.fail('invalid_input', 'before_balance_cut');
  -- El saldo inicial ya incluye lo anterior: registrarlo desde un documento lo contaría dos veces, en cualquiera de ellas.
  elsif exists (
    select from public.accounts account
    where account.owner_id = context.owner_id and account.opened_on > (content ->> 'postedOn')::date
      and account.id::text in (operation ->> 'accountId', operation ->> 'fromAccountId', operation ->> 'toAccountId')
  ) then
    perform private.fail('invalid_input', 'before_opening');
  end if;
end
$$;

-- Verifica la declaración aunque la diferencia sea cero y no haya un asiento para ese corte.
create function private.valid_balance_cut(command private.commands) returns boolean
language plpgsql stable set search_path = ''
as $$
declare
  account public.accounts;
  entry public.journal_entries;
  observed private.money := private.read_money(command.response -> 'balance');
  cut_on date := private.read_date(command.response -> 'through');
  before_number integer := (command.response ->> 'beforeNumber')::integer;
  difference numeric;
begin
  if command.name <> 'record_balance_cut' or command.source <> 'manual' or command.connection_id is not null then
    return false;
  end if;
  select * into strict account from public.accounts owned
    where owned.id = private.read_uuid(command.response -> 'accountId') and owned.owner_id = command.owner_id;
  select * into entry from public.journal_entries found where found.command_id = command.id;
  difference := observed.minor - private.balance_through(account.id, cut_on, before_number);
  return observed.unit = 'CLP' and account.unit = 'CLP'
    and account.product_kind in ('checking', 'demand', 'savings', 'cash')
    and cut_on >= account.opened_on and cut_on <= (command.recorded_at at time zone 'America/Santiago')::date
    and before_number between 1 and private.next_number(command.owner_id)
    and private.opening_known(account.id, before_number)
    and command.content_hash = private.content_hash(command.name, jsonb_build_object(
      'accountId', account.id, 'through', cut_on, 'balance', private.money_json('CLP', observed.minor)))
    and command.response = jsonb_build_object('outcome', 'created', 'accountId', account.id, 'through', cut_on,
      'entryId', entry.id, 'balance', private.money_json('CLP', observed.minor), 'beforeNumber', before_number)
    and case when difference = 0 then entry.id is null
      else entry.id is not null and entry.owner_id = command.owner_id and entry.book_unit = 'CLP'
        and entry.kind = 'opening' and entry.number = before_number and entry.occurred_on = cut_on
        and entry.posted_on = cut_on and entry.description = 'Ajuste de saldo de corte'
    end;
end
$$;

create or replace function private.command_has_result(command private.commands) returns boolean
language sql stable set search_path = ''
as $$
  select case command.name
    when 'record_balance_cut' then private.valid_balance_cut(command)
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

create or replace function private.verify_entries() returns void
language plpgsql stable set search_path = ''
as $$
declare
  owner public.owners;
  entry public.journal_entries;
  original public.journal_entries;
  opened record;
  cut_command private.commands;
  cut_amount private.money;
  opening_account private.account_state;
  opened_later boolean;
  operation private.operation;
  built private.built_entry;
  expected_number integer;
  consistent boolean;
begin
  for owner in select * from public.owners loop
    if (
      select count(*) from public.accounts nominal
      where nominal.owner_id = owner.id and nominal.system_role is not null and nominal.unit = owner.base_unit
    ) <> cardinality(private.nominal_roles()) then
      raise exception using errcode = 'data_corrupted',
        message = format('faltan cuentas nominales del propietario %s', owner.id);
    end if;

    expected_number := 0;
    for entry in select * from public.journal_entries e where e.owner_id = owner.id order by e.number loop
      expected_number := expected_number + 1;
      begin
        select * into cut_command from private.commands command
        where command.id = entry.command_id and command.name = 'record_balance_cut';
        if entry.kind = 'reversal' then
          select * into original from public.journal_entries e where e.id = entry.reverses_id;
          built := private.build_reversal(
            owner.id, owner.base_unit, original, entry.occurred_on, entry.number, true);
          consistent := original.number < entry.number and entry.posted_on = entry.occurred_on;
        elsif entry.kind = 'opening' and cut_command.id is not null then
          opening_account := private.load_account(
            owner.id, private.read_uuid(cut_command.response -> 'accountId'), entry.number, true);
          cut_amount := row('CLP', private.in_range(
            (private.read_money(cut_command.response -> 'balance')).minor
              - private.balance_through(opening_account.id, entry.posted_on, entry.number)))::private.money;
          built := private.build_opening(opening_account, owner.base_unit, entry.posted_on, cut_amount, null, true);
          perform private.check_positions(built);
          consistent := private.valid_balance_cut(cut_command);
        elsif entry.kind = 'opening' then
          select a.id, a.unit, a.class, a.opened_on, a.command_id, a.opening_known,
            row(p.unit, p.amount)::private.money as amount,
            case when p.fx_rate is not null then row(
              p.unit, entry.book_unit, p.fx_rate, p.fx_date, p.fx_source, p.fx_reference, p.fx_provider)::private.quote
            end as fx
          into strict opened
          from public.postings p join public.accounts a on a.id = p.account_id
          where p.entry_id = entry.id and p.position = 1 and a.product_kind is not null;
          opened_later := entry.command_id <> opened.command_id;
          if not opened_later then
            opening_account := row(opened.id, opened.unit, opened.class, true, 0, 0, 0)::private.account_state;
            consistent := opened.opening_known;
          else
            -- Apertura posterior: valía solo si todavía no se conocía y con las mismas condiciones de `record_opening`.
            opening_account := private.load_account(owner.id, opened.id, entry.number, true);
            consistent := not opening_account.opening_known
              and (opening_account.unit = owner.base_unit or (opening_account.quantity = 0 and opening_account.cost = 0));
            opening_account.opening_known := true;
          end if;
          built := private.build_opening(opening_account, owner.base_unit, opened.opened_on, opened.amount, opened.fx, true);
          perform private.check_positions(built);
          consistent := consistent and (entry.occurred_on, entry.posted_on) = (opened.opened_on, opened.opened_on);
        else
          operation := private.read_operation(entry.intent);
          built := private.build_operation(
            owner.id, owner.base_unit, operation, entry.occurred_on, entry.number, true);
          consistent := operation.type = entry.kind
            and operation.related_entry_id is not distinct from entry.related_entry_id;
        end if;
        consistent := consistent and entry.number = expected_number
          and private.entry_json(entry.id) -> 'postings' = private.postings_json(built)
          and (entry.unmeasured_fx, entry.unmeasured_uf) = (built.unmeasured_fx, built.unmeasured_uf)
          and exists (
            select from private.commands command where command.id = entry.command_id and case entry.kind
              when 'opening' then case when cut_command.id is not null
                then command.response ->> 'entryId' = entry.id::text and command.name = 'record_balance_cut'
                else command.response ->> 'openingEntryId' = entry.id::text and case
                -- La huella de `open_account` se recalcula más abajo, junto con los datos de la cuenta.
                when not opened_later then command.name = 'open_account'
                else command.name = 'record_opening' and command.response = private.opened_json(opening_account.id, entry.id)
                  and command.content_hash = private.content_hash(command.name, jsonb_build_object(
                    'accountId', opening_account.id,
                    'opening', private.entry_json(entry.id) - array['id', 'reverses', 'reversedBy', 'recordedAt']))
              end
              end
              when 'reversal' then command.name = 'reverse_journal_entry'
                and command.response ->> 'entryId' = entry.id::text
                and command.content_hash = private.content_hash(command.name, jsonb_build_object(
                  'entryId', entry.reverses_id, 'reversedOn', entry.occurred_on, 'reason', entry.description))
              else command.name = 'post_journal_entry' and command.response ->> 'entryId' = entry.id::text
                and command.content_hash = private.content_hash(command.name, private.operation_content(
                  jsonb_build_object('intent', entry.intent, 'occurredOn', entry.occurred_on,
                    'postedOn', entry.posted_on, 'description', entry.description)))
            end
          );
      exception when raise_exception or data_exception or no_data_found then
        consistent := false;
      end;
      if consistent is not true then
        raise exception using errcode = 'data_corrupted',
          message = format('el asiento %s del propietario %s no corresponde a su intención', entry.number, owner.id);
      end if;
    end loop;
  end loop;

  -- Lo declarado al abrir una cuenta (nombre, institución, producto, unidad, fecha y si se conocía el saldo) más su asiento
  -- de apertura deben reproducir la huella del comando que la creó.
  if exists (
    select from public.accounts account
    left join public.journal_entries opening on opening.command_id = account.command_id and opening.kind = 'opening'
    where account.product_kind is not null and not exists (
      select from private.commands command
      where command.id = account.command_id and command.name = 'open_account'
        and command.response = private.opened_json(account.id, opening.id)
        and command.content_hash = private.content_hash(command.name, jsonb_build_object(
          'account', jsonb_build_object(
            'name', account.name, 'institution', account.institution, 'productKind', account.product_kind,
            'unit', account.unit, 'openedOn', account.opened_on),
          'openingKnown', account.opening_known,
          'opening', jsonb_set(
            private.entry_json(opening.id) - array['id', 'reverses', 'reversedBy', 'recordedAt'],
            '{postings,0,account}', '{"kind": "opening"}')))
    )
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una cuenta no corresponde a su apertura';
  end if;

  -- Un saldo inicial cero declarado después no tiene asiento: se comprueba contra su comando y el estado de ese momento.
  if exists (
    select from public.opening_declarations declared
    join public.accounts account on account.id = declared.account_id
    join public.owners holder on holder.id = declared.owner_id
    cross join lateral private.position_of(account.id, declared.since) position
    where private.opening_recorded(account.id, declared.since)
      or (account.unit <> holder.base_unit and (position.quantity <> 0 or position.cost <> 0))
      or declared.since > (
        select count(*) + 1 from public.journal_entries written where written.owner_id = declared.owner_id)
      or not exists (
        select from private.commands command
        where command.id = declared.command_id and command.name = 'record_opening'
          and command.response = private.opened_json(account.id, null)
          and command.content_hash = private.content_hash(
            command.name, jsonb_build_object('accountId', account.id, 'opening', null))
      )
  ) then
    raise exception using errcode = 'data_corrupted', message = 'un saldo inicial declarado no corresponde a su comando';
  end if;

  -- Una cuenta cerrada no tiene saldo ni movimientos posteriores, y la cerró un comando con esa misma fecha.
  if exists (
    select from public.accounts account
    cross join lateral private.position_of(account.id) position
    where account.closed_on is not null and (
      not private.opening_known(account.id) or position.quantity <> 0 or position.cost <> 0
      or private.last_activity(account.id) > account.closed_on
      or not exists (
        select from private.commands command
        where command.owner_id = account.owner_id and command.name = 'close_account'
          and command.response = jsonb_build_object('outcome', 'created', 'accountId', account.id)
          and command.content_hash = private.content_hash(
            command.name, jsonb_build_object('accountId', account.id, 'closedOn', account.closed_on))
      )
    )
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una cuenta cerrada no corresponde a su cierre';
  end if;

  if exists (select from private.commands command where not private.command_has_result(command)) then
    raise exception using errcode = 'data_corrupted', message = 'un comando aceptado no tiene su resultado';
  end if;

  if exists (
    select from public.reviews review
    where review.content_hash <> private.content_hash('enqueue_review', review.operation - 'idempotency')
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una revisión no corresponde a su huella';
  end if;

  if exists (
    select from public.classifications classification
    join public.classification_splits part on part.classification_id = classification.id
    cross join lateral private.movement_of(classification.entry_id) movement
    group by classification.id, movement.unit, movement.amount
    having sum(part.amount) <> movement.amount or bool_or(part.unit <> movement.unit)
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una clasificación no suma su movimiento';
  end if;

  perform private.verify_cards();
end
$$;
