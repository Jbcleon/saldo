-- Comprobación de la historia con tarjetas. `verify_ledger` es la misma, salvo que busca el resultado de cada comando en
-- `command_has_result` y termina con `verify_cards`: un módulo nuevo amplía esas dos y no vuelve a copiarla.

/* Cada comando aceptado dejó algo escrito. */
create function private.command_has_result(command private.commands) returns boolean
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
    else exists (select from public.journal_entries e where e.command_id = command.id)
  end
$$;

/* Lo guardado de cada tarjeta reproduce la huella y la respuesta de su comando, y se refiere a una tarjeta. */
create function private.verify_cards() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if exists (
    select from (
      select terms.command_id, 'set_card_terms' as name, account.product_kind,
        jsonb_build_object('accountId', terms.account_id) as response,
        jsonb_build_object(
          'accountId', terms.account_id, 'effectiveFrom', terms.effective_from,
          'creditLimit', private.optional_money(terms.unit, terms.credit_limit), 'closingDay', terms.closing_day,
          'dueDay', terms.due_day) as content
      from public.card_terms terms join public.accounts account on account.id = terms.account_id
      union all
      select statement.command_id, 'record_statement', account.product_kind,
        jsonb_build_object('statementId', statement.id),
        jsonb_build_object(
          'accountId', statement.account_id, 'closingOn', statement.closing_on, 'dueOn', statement.due_on,
          'total', private.money_json(statement.unit, statement.total),
          'minimum', private.optional_money(statement.unit, statement.minimum))
      from public.card_statements statement join public.accounts account on account.id = statement.account_id
      union all
      select plan.command_id, 'set_installment_plan',
        case when plan.first_closing_on >= entry.posted_on then private.card_of(entry.id) end,
        jsonb_build_object('entryId', plan.entry_id),
        jsonb_build_object(
          'entryId', plan.entry_id, 'count', plan.count, 'interest', 'none', 'firstClosingOn', plan.first_closing_on)
      from public.installment_plans plan join public.journal_entries entry on entry.id = plan.entry_id
    ) saved
    join private.commands command on command.id = saved.command_id
    where saved.product_kind is distinct from 'credit_card' or command.name <> saved.name
      or command.response <> '{"outcome": "created"}' || saved.response
      or command.content_hash <> private.content_hash(saved.name, saved.content)
  ) then
    raise exception using errcode = 'data_corrupted', message = 'los datos de una tarjeta no corresponden a su comando';
  end if;
end
$$;

/*
 * Recalcula cada asiento en el orden en que se escribió, con los saldos de ese momento, y exige que sea idéntico al
 * guardado y a la huella del comando que lo creó. Detecta lo que ninguna restricción de tabla ve: una tasa, un costo o
 * una diferencia alterados, un asiento que falta, una cuenta distinta de la que se abrió, un cierre o un saldo inicial
 * que no corresponden a su comando, o una división que no suma. No
 * prueba quién creó el respaldo: eso le corresponde a su cifrado autenticado.
 */
create or replace function private.verify_ledger() returns void
language plpgsql stable set search_path = ''
as $$
declare
  owner public.owners;
  entry public.journal_entries;
  original public.journal_entries;
  opened record;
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
    ) <> 11 then
      raise exception using errcode = 'data_corrupted',
        message = format('faltan cuentas nominales del propietario %s', owner.id);
    end if;

    expected_number := 0;
    for entry in select * from public.journal_entries e where e.owner_id = owner.id order by e.number loop
      expected_number := expected_number + 1;
      begin
        if entry.kind = 'reversal' then
          select * into original from public.journal_entries e where e.id = entry.reverses_id;
          built := private.build_reversal(
            owner.id, owner.base_unit, original, entry.occurred_on, entry.number, true);
          consistent := original.number < entry.number and entry.posted_on = entry.occurred_on;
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
              when 'opening' then command.response ->> 'openingEntryId' = entry.id::text and case
                -- La huella de `open_account` se recalcula más abajo, junto con los datos de la cuenta.
                when not opened_later then command.name = 'open_account'
                else command.name = 'record_opening' and command.response = private.opened_json(opening_account.id, entry.id)
                  and command.content_hash = private.content_hash(command.name, jsonb_build_object(
                    'accountId', opening_account.id,
                    'opening', private.entry_json(entry.id) - array['id', 'reverses', 'reversedBy', 'recordedAt']))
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
