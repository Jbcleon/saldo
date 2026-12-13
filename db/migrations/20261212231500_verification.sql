-- Comprobación de la historia completa. Solo la ejecuta el administrador, al restaurar un respaldo o como control.

/*
 * Recalcula cada asiento en el orden en que se escribió, con los saldos de ese momento, y exige que sea idéntico al
 * guardado y a la huella del comando que lo creó. Detecta lo que ninguna restricción de tabla ve: una tasa, un costo o
 * una diferencia alterados, un asiento que falta, una cuenta distinta de la que se abrió o una división que no suma. No
 * prueba quién creó el respaldo: eso le corresponde a su cifrado autenticado.
 */
create function private.verify_ledger() returns void
language plpgsql stable set search_path = ''
as $$
declare
  owner public.owners;
  entry public.journal_entries;
  original public.journal_entries;
  opened record;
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
          select row(a.id, a.unit, a.class, true, 0, 0, 0)::private.account_state as account, a.opened_on, a.command_id,
            a.opening_known, row(p.unit, p.amount)::private.money as amount,
            case when p.fx_rate is not null then row(
              p.unit, entry.book_unit, p.fx_rate, p.fx_date, p.fx_source, p.fx_reference, p.fx_provider)::private.quote
            end as fx
          into strict opened
          from public.postings p join public.accounts a on a.id = p.account_id
          where p.entry_id = entry.id and p.position = 1 and a.product_kind is not null;
          built := private.build_opening(
            opened.account, owner.base_unit, opened.opened_on, opened.amount, opened.fx, true);
          consistent := entry.command_id = opened.command_id and opened.opening_known
            and (entry.occurred_on, entry.posted_on) = (opened.opened_on, opened.opened_on);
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
              when 'opening' then command.name = 'open_account' and command.response ->> 'openingEntryId' = entry.id::text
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
        and command.response = jsonb_build_object(
          'outcome', 'created', 'accountId', account.id, 'openingEntryId', opening.id)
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

  if exists (
    select from private.commands command
    where not exists (select from public.journal_entries e where e.command_id = command.id)
      and not exists (select from public.classifications c where c.command_id = command.id)
      and not exists (
        select from public.accounts a
        where a.command_id = command.id and command.response ->> 'openingEntryId' is null
      )
  ) then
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
end
$$;
