/* Excepción acotada a asientos manuales aislados. Las constancias no contienen montos ni descripciones. */
create table private.deleted_account_entries (
  id uuid primary key,
  owner_id uuid not null references public.owners,
  account_id uuid not null references private.deleted_accounts (account_id),
  command_id uuid not null,
  number integer not null check (number > 0),
  unique (owner_id, number),
  unique (command_id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
create index deleted_account_entries_account on private.deleted_account_entries (account_id);
alter table private.deleted_account_entries enable row level security;
revoke all on private.deleted_account_entries from public, anon, authenticated, service_role;
create policy ledger_read_deleted_entries on private.deleted_account_entries for select to saldo_ledger
  using (owner_id = (select private.current_owner()));
create policy ledger_insert_deleted_entries on private.deleted_account_entries for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()));
grant select, insert on private.deleted_account_entries to saldo_ledger;
create trigger deleted_account_entries_permanent before update or delete or truncate on private.deleted_account_entries
  for each statement execute function private.reject_change();

create or replace function private.next_number(owner uuid) returns integer
language sql stable set search_path = ''
as $$
  select greatest(
    coalesce((select max(entry.number) from public.journal_entries entry where entry.owner_id = owner), 0),
    coalesce((select max(entry.number) from private.deleted_account_entries entry where entry.owner_id = owner), 0)
  ) + 1
$$;

create or replace function private.current_balance_cuts(owner uuid) returns table (account_id uuid, cut_on date)
language sql stable set search_path = ''
as $$
  select (command.response ->> 'accountId')::uuid, max((command.response ->> 'through')::date)
  from private.commands command
  where command.owner_id = owner and command.name = 'record_balance_cut' and command.response ? 'accountId'
    and not exists (
      select from public.journal_entries reversal
      where reversal.owner_id = owner and reversal.reverses_id::text = command.response ->> 'entryId'
    )
  group by command.response ->> 'accountId'
$$;

create function private.guard_removal_role() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'saldo_ledger' then
    raise exception using errcode = 'restrict_violation', message = format('%s es inmutable', tg_table_name);
  end if;
  return null;
end
$$;

/* Una fila se borra solo si su asiento tiene constancia y la cuenta tiene un comando de eliminación. */
create function private.guard_isolated_entry_delete() returns trigger
language plpgsql set search_path = ''
as $$
declare
  affected uuid;
begin
  affected := case tg_table_name
    when 'journal_entries' then (to_jsonb(old) ->> 'id')::uuid
    when 'classification_splits' then (
      select c.entry_id from public.classifications c where c.id = (to_jsonb(old) ->> 'classification_id')::uuid)
    else (to_jsonb(old) ->> 'entry_id')::uuid
  end;
  if not exists (
    select from private.deleted_account_entries d
    join private.deleted_accounts account on account.account_id = d.account_id and account.owner_id = d.owner_id
    join private.commands command on command.id = account.delete_command_id
    where d.id = affected and d.owner_id = old.owner_id and command.name = 'delete_isolated_account'
  ) then
    perform private.fail('account_in_use');
  end if;
  return old;
end
$$;

do $guard$
declare
  target text;
begin
  foreach target in array array['journal_entries', 'postings', 'classifications', 'classification_splits'] loop
    execute format('drop trigger append_only on public.%I', target);
    execute format('create trigger append_only before update or truncate on public.%I
      for each statement execute function private.reject_change()', target);
    execute format('create trigger guarded_delete_role before delete on public.%I
      for each statement execute function private.guard_removal_role()', target);
    execute format('create trigger guarded_delete before delete on public.%I
      for each row execute function private.guard_isolated_entry_delete()', target);
    execute format('create policy ledger_guarded_delete on public.%I for delete to saldo_ledger
      using (owner_id = (select private.current_owner()))', target);
    execute format('grant delete on public.%I to saldo_ledger', target);
  end loop;
end
$guard$;

/* La respuesta original puede contener saldos. Se destruye y solo queda el identificador de la cuenta borrada. */
create function private.guard_removed_command_response() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.response ? 'deletedAccountId'
    or to_jsonb(new) - 'response' <> to_jsonb(old) - 'response'
    or not exists (
      select from private.deleted_accounts account
      join private.commands deletion on deletion.id = account.delete_command_id
      where account.owner_id = old.owner_id and deletion.name = 'delete_isolated_account'
        and new.response = jsonb_build_object('deletedAccountId', account.account_id)
        and (
          (old.name in ('open_account', 'record_opening', 'record_balance_cut', 'close_account')
            and old.response ->> 'accountId' = account.account_id::text)
          or exists (
            select from private.deleted_account_entries marker
            join public.journal_entries entry on entry.id = marker.id and entry.owner_id = marker.owner_id
            where marker.account_id = account.account_id and marker.owner_id = account.owner_id
              and (entry.command_id = old.id or exists (
                select from public.classifications c where c.entry_id = entry.id and c.command_id = old.id
              ))
          )
        )
    ) then
    perform private.fail('account_in_use');
  end if;
  return new;
end
$$;

drop trigger append_only on private.commands;
create trigger append_only before delete or truncate on private.commands
  for each statement execute function private.reject_change();
create trigger guarded_response_role before update on private.commands
  for each statement execute function private.guard_removal_role();
create trigger guarded_response before update on private.commands
  for each row execute function private.guard_removed_command_response();
create policy ledger_redact_own_commands on private.commands for update to saldo_ledger
  using (owner_id = (select private.current_owner())) with check (owner_id = (select private.current_owner()));
grant update (response) on private.commands to saldo_ledger;

create function private.guard_removed_opening_declaration() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if not exists (
    select from private.commands c
    where c.id = old.command_id and c.owner_id = old.owner_id
      and c.response = jsonb_build_object('deletedAccountId', old.account_id)
  ) then
    perform private.fail('account_in_use');
  end if;
  return old;
end
$$;

drop trigger append_only on public.opening_declarations;
create trigger append_only before update or truncate on public.opening_declarations
  for each statement execute function private.reject_change();
create trigger guarded_delete_role before delete on public.opening_declarations
  for each statement execute function private.guard_removal_role();
create trigger guarded_delete before delete on public.opening_declarations
  for each row execute function private.guard_removed_opening_declaration();
create policy ledger_guarded_delete on public.opening_declarations for delete to saldo_ledger
  using (owner_id = (select private.current_owner()));
grant delete on public.opening_declarations to saldo_ledger;

create or replace function private.guard_unused_account_delete() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'saldo_ledger' or old.product_kind is null
    or not exists (
      select from private.deleted_accounts a
      where a.account_id = old.id and a.owner_id = old.owner_id
        and a.open_command_id = old.command_id and a.closed_on is not distinct from old.closed_on
    )
    or exists (select from public.postings p where p.account_id = old.id)
    or exists (
      select from public.audit_events event
      where event.owner_id = old.owner_id and event.entity_id = old.id and event.action = 'record_balance_cut'
        and not exists (
          select from private.commands c where c.id = event.command_id
            and c.response = jsonb_build_object('deletedAccountId', old.id)
        )
    )
  then
    perform private.fail('account_in_use');
  end if;
  return old;
end
$$;


create or replace function private.begin_command(key jsonb, command text, content jsonb) returns private.command_context
language plpgsql set search_path = ''
as $$
declare
  context private.command_context := private.open_command(key, command, content);
  previous private.commands := private.recorded_command(context);
begin
  if previous.id is not null then
    if previous.response ? 'deletedAccountId' then perform private.fail('not_found'); end if;
    if previous.content_hash <> context.content_hash then
      perform private.fail('idempotency_conflict');
    end if;
    context.replay := previous.response || '{"outcome": "replayed"}';
    return context;
  end if;
  perform private.check_connection(context);
  context.command_id := gen_random_uuid();
  return context;
end
$$;


create function private.delete_isolated_account(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  target uuid;
  entries uuid[];
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId');
  context := private.begin_command(request -> 'idempotency', 'delete_isolated_account', request - 'idempotency');
  if context.source <> 'manual' or context.connection_id is not null then perform private.fail('invalid_input'); end if;
  if context.replay is not null then return context.replay; end if;
  target := private.read_uuid(request -> 'accountId');
  perform from public.accounts a where a.id = target and a.owner_id = context.owner_id
    and a.product_kind is not null;
  if not found then perform private.fail('not_found'); end if;

  select coalesce(array_agg(distinct p.entry_id), array[]::uuid[]) into entries
  from public.postings p where p.account_id = target and p.owner_id = context.owner_id;
  if exists (
    select from public.journal_entries entry join private.commands c on c.id = entry.command_id
    where entry.id = any(entries) and (
      entry.kind not in ('opening', 'income', 'expense') or c.source <> 'manual' or c.connection_id is not null
      or entry.reverses_id is not null or entry.related_entry_id is not null
    )
  ) or exists (
    select from public.postings p join public.accounts a on a.id = p.account_id
    where p.entry_id = any(entries) and a.product_kind is not null and a.id <> target
  ) or exists (
    select from public.reviews r where r.owner_id = context.owner_id and strpos(r.operation::text, target::text) > 0
  ) then
    perform private.fail('account_in_use');
  end if;

  response := private.record_command(context, target, jsonb_build_object('accountId', target));
  insert into private.deleted_accounts (account_id, owner_id, open_command_id, delete_command_id, closed_on)
    select a.id, a.owner_id, a.command_id, context.command_id, a.closed_on from public.accounts a
    where a.id = target and a.owner_id = context.owner_id;
  insert into private.deleted_account_entries (id, owner_id, account_id, command_id, number)
    select e.id, e.owner_id, target, e.command_id, e.number from public.journal_entries e
    where e.owner_id = context.owner_id and e.id = any(entries);

  update private.commands c set response = jsonb_build_object('deletedAccountId', target)
  where c.owner_id = context.owner_id and (
    (c.name in ('open_account', 'record_opening', 'record_balance_cut', 'close_account')
      and c.response ->> 'accountId' = target::text)
    or exists (select from public.journal_entries e where e.id = any(entries) and e.command_id = c.id)
    or exists (select from public.classifications x where x.entry_id = any(entries) and x.command_id = c.id)
  );
  delete from public.classification_splits s using public.classifications c
    where c.id = s.classification_id and c.owner_id = context.owner_id and c.entry_id = any(entries);
  delete from public.classifications where owner_id = context.owner_id and entry_id = any(entries);
  delete from public.postings where owner_id = context.owner_id and entry_id = any(entries);
  delete from public.journal_entries where owner_id = context.owner_id and id = any(entries);
  delete from public.opening_declarations where account_id = target and owner_id = context.owner_id;
  delete from public.accounts where id = target and owner_id = context.owner_id;
  if not found then perform private.fail('not_found'); end if;
  return response;
exception
  when foreign_key_violation then perform private.fail('account_in_use');
end
$$;

revoke execute on function private.delete_isolated_account(jsonb) from public, anon, service_role;
select private.publish_command('delete_isolated_account');
revoke execute on function public.delete_isolated_account(jsonb) from public, anon, service_role;

create or replace function private.command_has_result(command private.commands) returns boolean
language sql stable set search_path = ''
as $$
  select case
    when command.response ? 'deletedAccountId' then exists (
      select from private.deleted_accounts account
      join private.commands deletion on deletion.id = account.delete_command_id
      where account.owner_id = command.owner_id
        and account.account_id::text = command.response ->> 'deletedAccountId'
        and deletion.name = 'delete_isolated_account'
        and command.response = jsonb_build_object('deletedAccountId', account.account_id)
        and command.name in ('open_account', 'record_opening', 'record_balance_cut', 'close_account',
          'post_journal_entry', 'classify_entry')
    )
    else case command.name
    when 'record_balance_cut' then private.valid_balance_cut(command)
    when 'classify_entry' then exists (select from public.classifications c where c.command_id = command.id)
    when 'open_account' then exists (select from public.accounts a where a.command_id = command.id)
      or exists (
        select from private.deleted_accounts a
        where a.open_command_id = command.id and a.owner_id = command.owner_id
          and command.response = jsonb_build_object(
            'outcome', 'created', 'accountId', a.account_id, 'openingEntryId', null)
      )
    when 'delete_unused_account' then exists (
      select from private.deleted_accounts a
      where a.delete_command_id = command.id and a.owner_id = command.owner_id
        and command.response = jsonb_build_object('outcome', 'created', 'accountId', a.account_id)
        and command.content_hash = private.content_hash(command.name, jsonb_build_object('accountId', a.account_id))
        and not exists (select from public.accounts alive where alive.id = a.account_id)
    )
    when 'record_opening' then exists (select from public.journal_entries e where e.command_id = command.id)
      or exists (select from public.opening_declarations d where d.command_id = command.id)
    when 'close_account' then exists (
      select from public.accounts a
      where a.id::text = command.response ->> 'accountId' and a.owner_id = command.owner_id and a.closed_on is not null)
      or exists (
        select from private.deleted_accounts a
        where a.owner_id = command.owner_id and a.account_id::text = command.response ->> 'accountId'
          and a.closed_on is not null and command.content_hash = private.content_hash(
            command.name, jsonb_build_object('accountId', a.account_id, 'closedOn', a.closed_on))
      )
    when 'delete_isolated_account' then exists (
      select from private.deleted_accounts a
      where a.delete_command_id = command.id and a.owner_id = command.owner_id
        and command.response = jsonb_build_object('outcome', 'created', 'accountId', a.account_id)
        and command.content_hash = private.content_hash(command.name, jsonb_build_object('accountId', a.account_id))
        and not exists (select from public.accounts alive where alive.id = a.account_id)
    )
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
  end end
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

    if exists (
      select from (
        select journal.number from public.journal_entries journal where journal.owner_id = owner.id
        union all
        select deleted.number from private.deleted_account_entries deleted where deleted.owner_id = owner.id
      ) numbered
      having count(*) <> coalesce(max(number), 0) or count(distinct number) <> count(*)
    ) then
      raise exception using errcode = 'data_corrupted', message = 'falta un número de asiento';
    end if;
    for entry in select * from public.journal_entries e where e.owner_id = owner.id order by e.number loop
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
        consistent := consistent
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
      or declared.since > private.next_number(declared.owner_id)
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

  if exists (
    select from private.deleted_account_entries marker
    where exists (select from public.journal_entries live_entry where live_entry.id = marker.id)
      or not exists (
        select from private.deleted_accounts account
        join private.commands deletion on deletion.id = account.delete_command_id
        join private.commands removed_command on removed_command.id = marker.command_id
          and removed_command.owner_id = marker.owner_id
        where account.account_id = marker.account_id and account.owner_id = marker.owner_id
          and deletion.name = 'delete_isolated_account'
          and removed_command.response = jsonb_build_object('deletedAccountId', marker.account_id)
          and removed_command.name in ('open_account', 'record_opening', 'record_balance_cut', 'post_journal_entry')
      )
  ) then
    raise exception using errcode = 'data_corrupted', message = 'constancia de asiento eliminado inválida';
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

grant create on schema private to saldo_ledger;
set local role saldo_ledger;
create or replace function private.recorded_entry(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  recorded private.commands;
begin
  perform private.require_keys(request, 'idempotency', 'occurredOn', 'postedOn', 'description', 'intent');
  context := private.open_command(
    request -> 'idempotency', 'post_journal_entry', private.operation_content(request));
  recorded := private.recorded_command(context);
  if recorded.id is null then
    return null;
  elsif recorded.response ? 'deletedAccountId' then
    perform private.fail('not_found');
  elsif recorded.content_hash <> context.content_hash then
    perform private.fail('idempotency_conflict');
  end if;
  return recorded.response || '{"outcome": "replayed"}';
end
$$;
reset role;
revoke create on schema private from saldo_ledger;
