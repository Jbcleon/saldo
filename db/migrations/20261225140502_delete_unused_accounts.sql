-- Elimina solo cuentas sin asientos ni dependencias. Conserva los identificadores de auditoría, sin el nombre.
create table private.deleted_accounts (
  account_id uuid primary key,
  owner_id uuid not null references public.owners (id),
  open_command_id uuid not null unique references private.commands (id),
  delete_command_id uuid not null unique references private.commands (id),
  closed_on date
);

create index deleted_accounts_owner on private.deleted_accounts (owner_id);

alter table private.deleted_accounts enable row level security;
revoke all on private.deleted_accounts from public, anon, authenticated, service_role;
create policy ledger_read_deleted on private.deleted_accounts for select to saldo_ledger
  using (owner_id = (select private.current_owner()));
create policy ledger_insert_deleted on private.deleted_accounts for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()));
grant select, insert on private.deleted_accounts to saldo_ledger;
create trigger deleted_accounts_permanent before update or delete or truncate on private.deleted_accounts
  for each statement execute function private.reject_change();

drop trigger accounts_permanent on public.accounts;
create trigger accounts_no_truncate before truncate on public.accounts
  for each statement execute function private.reject_change();

create function private.guard_unused_account_delete() returns trigger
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
    )
  then
    perform private.fail('account_in_use');
  end if;
  return old;
end
$$;

create trigger accounts_guard_delete before delete on public.accounts
  for each row execute function private.guard_unused_account_delete();
create policy ledger_delete_unused on public.accounts for delete to saldo_ledger
  using (owner_id = (select private.current_owner()) and product_kind is not null);
grant delete on public.accounts to saldo_ledger;

create function private.delete_unused_account(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  target public.accounts;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId');
  context := private.begin_command(request -> 'idempotency', 'delete_unused_account', request - 'idempotency');
  if context.source <> 'manual' or context.connection_id is not null then
    perform private.fail('invalid_input');
  end if;
  if context.replay is not null then
    return context.replay;
  end if;

  select * into target from public.accounts a
  where a.id = private.read_uuid(request -> 'accountId') and a.owner_id = context.owner_id
    and a.product_kind is not null;
  if not found then
    perform private.fail('not_found');
  end if;

  response := private.record_command(context, target.id, jsonb_build_object('accountId', target.id));
  insert into private.deleted_accounts (account_id, owner_id, open_command_id, delete_command_id, closed_on)
  values (target.id, target.owner_id, target.command_id, context.command_id, target.closed_on);
  delete from public.accounts where id = target.id and owner_id = context.owner_id;
  if not found then
    perform private.fail('not_found');
  end if;
  return response;
exception
  when foreign_key_violation then perform private.fail('account_in_use');
end
$$;

revoke execute on function private.delete_unused_account(jsonb) from public, anon, service_role;
grant execute on function private.delete_unused_account(jsonb) to authenticated;
create function public.delete_unused_account(request jsonb) returns jsonb
language sql set search_path = ''
as $$ select private.delete_unused_account(request) $$;
revoke execute on function public.delete_unused_account(jsonb) from public, anon, service_role;
grant execute on function public.delete_unused_account(jsonb) to authenticated;
grant create on schema private to saldo_ledger;
alter function private.delete_unused_account(jsonb) owner to saldo_ledger;
revoke create on schema private from saldo_ledger;

create or replace function private.command_has_result(command private.commands) returns boolean
language sql stable set search_path = ''
as $$
  select case command.name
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
