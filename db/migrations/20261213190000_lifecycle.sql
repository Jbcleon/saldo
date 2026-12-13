-- Vida de una cuenta: apertura declarada después de crearla y cierre.

-- Saldo inicial cero declarado después. No genera un asiento, así que su registro vive aquí. `since` es el número del
-- primer asiento posterior: antes de él la apertura era desconocida, y la historia se recalcula con esa cobertura.
alter table public.accounts add unique (id, owner_id);
create table public.opening_declarations (
  command_id  uuid primary key,
  owner_id    uuid not null references public.owners,
  account_id  uuid not null unique,
  since       integer not null check (since > 0),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (account_id, owner_id) references public.accounts (id, owner_id)
);
create index opening_declarations_owner on public.opening_declarations (owner_id);

create trigger append_only before update or delete or truncate on public.opening_declarations
  for each statement execute function private.reject_change();
alter table public.opening_declarations enable row level security;
revoke all on public.opening_declarations from public, anon, authenticated, service_role;
create policy owner_select on public.opening_declarations for select to authenticated, saldo_ledger
  using (owner_id = (select private.current_owner()));
create policy ledger_insert on public.opening_declarations for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()));
grant select on public.opening_declarations to authenticated, saldo_ledger;
grant insert on public.opening_declarations to saldo_ledger;

/* Lo que dicen los asientos de apertura o, si no hubo ninguno, lo que se declaró al crear la cuenta. */
create function private.opening_recorded(account uuid, before integer default 2147483647) returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(bool_or(not exists (
    select from public.journal_entries reversal where reversal.reverses_id = opening.id and reversal.number < before
  )), (select declared.opening_known from public.accounts declared where declared.id = account))
  from public.journal_entries opening
  join public.postings posting on posting.entry_id = opening.id
  where opening.kind = 'opening' and posting.account_id = account and opening.number < before
$$;

/* La apertura se conoce si su asiento sigue vigente o si se declaró saldo cero, al crear la cuenta o después. */
create or replace function private.opening_known(account uuid, before integer default 2147483647) returns boolean
language sql stable set search_path = ''
as $$
  select private.opening_recorded(account, before) or exists (
    select from public.opening_declarations declared where declared.account_id = account and declared.since <= before
  )
$$;

/* Una cuenta puede cambiar de nombre o cerrarse una sola vez, pero no reabrirse ni cambiar de naturaleza o propietario. */
create or replace function private.guard_account() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- `class` es una columna generada: en un trigger BEFORE todavía no tiene valor.
  if (to_jsonb(new) - array['name', 'institution', 'closed_on', 'class'])
    <> (to_jsonb(old) - array['name', 'institution', 'closed_on', 'class']) then
    raise exception using errcode = 'restrict_violation', message = 'la identidad de una cuenta es inmutable';
  elsif old.closed_on is not null and new.closed_on is distinct from old.closed_on then
    raise exception using errcode = 'restrict_violation', message = 'el cierre de una cuenta es definitivo';
  end if;
  return new;
end
$$;

-- El rol de los comandos solo puede poner la fecha de cierre, y solo en cuentas del propietario de la sesión.
create policy ledger_update on public.accounts for update to saldo_ledger
  using (owner_id = (select private.current_owner()))
  with check (owner_id = (select private.current_owner()));
grant update (closed_on) on public.accounts to saldo_ledger;

/*
 * Registra el saldo inicial de una cuenta cuya apertura no se conoce. Como en `open_account`, el asiento se reconstruye:
 * del cliente solo se toman el importe y la cotización.
 */
create function private.record_opening(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account private.account_state;
  opening jsonb := nullif(request -> 'opening', 'null');
  opened_on date;
  number integer;
  built private.built_entry;
  entry uuid;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId', 'opening');
  context := private.begin_command(request -> 'idempotency', 'record_opening', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;

  number := private.next_number(context.owner_id);
  account := private.load_account(context.owner_id, private.read_uuid(request -> 'accountId'), number, false);
  if account.opening_known then
    perform private.fail('already_opened');
  elsif account.unit <> context.base_unit and (account.quantity <> 0 or account.cost <> 0) then
    -- El costo promedio de lo que ya salió no se puede reconstruir sin una regla aprobada.
    perform private.fail('review_required', 'recorded_position');
  end if;
  if opening is not null then
    entry := gen_random_uuid();
    account.opening_known := true;
    select owned.opened_on into opened_on from public.accounts owned where owned.id = account.id;
    built := private.build_opening(
      account, context.base_unit, opened_on, private.read_money(opening #> '{postings,0,amount}'),
      case when opening #> '{postings,0,fx}' <> 'null' then private.read_quote(opening #> '{postings,0,fx}') end, false);
    perform private.check_positions(built);
    -- Como texto, por la misma razón que en `open_account`.
    if opening::text <> jsonb_build_object(
      'kind', 'opening', 'occurredOn', opened_on, 'postedOn', opened_on, 'description', 'Saldo inicial',
      'bookUnit', context.base_unit, 'relatedEntryId', null, 'unmeasuredFx', '[]'::jsonb, 'unmeasuredUf', '[]'::jsonb,
      'postings', private.postings_json(built)
    )::text then
      perform private.fail('invalid_input', 'opening_postings');
    end if;
  end if;

  response := private.record_command(
    context, account.id, jsonb_build_object('accountId', account.id, 'openingEntryId', entry));
  if opening is null then
    insert into public.opening_declarations (command_id, owner_id, account_id, since)
    values (context.command_id, context.owner_id, account.id, number);
  else
    perform private.insert_entry(
      context, entry, number, 'opening', opened_on, opened_on, 'Saldo inicial', null, null, null, built);
  end if;
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Cierra una cuenta sin saldo. No escribe asientos, y desde entonces ninguno puede tocarla. */
create function private.close_account(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account private.account_state;
  closing date;
  earliest date;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'accountId', 'closedOn');
  context := private.begin_command(request -> 'idempotency', 'close_account', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;

  closing := private.read_date(request -> 'closedOn');
  account := private.load_account(
    context.owner_id, private.read_uuid(request -> 'accountId'), private.next_number(context.owner_id), false);
  if not account.opening_known then
    perform private.fail('balance_unknown');
  elsif account.quantity <> 0 or account.cost <> 0 then
    perform private.fail('balance_not_zero');
  end if;
  select greatest(owned.opened_on, private.last_activity(owned.id)) into earliest
  from public.accounts owned where owned.id = account.id;
  if closing < earliest then
    perform private.fail('invalid_input', 'closed_on');
  end if;

  response := private.record_command(context, account.id, jsonb_build_object('accountId', account.id));
  update public.accounts set closed_on = closing where id = account.id;
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Última fecha, del hecho o contable, en que un asiento tocó la cuenta. */
create function private.last_activity(account uuid) returns date
language sql stable set search_path = ''
as $$
  select max(greatest(entry.occurred_on, entry.posted_on))
  from public.postings posting join public.journal_entries entry on entry.id = posting.entry_id
  where posting.account_id = account
$$;

grant execute on function private.opening_recorded(uuid, integer) to authenticated, saldo_ledger;
grant execute on function private.last_activity(uuid) to saldo_ledger;

-- Igual que los demás comandos: la función de `private` corre como `saldo_ledger` y su envoltorio de `public` es
-- `security invoker`.
grant create on schema private to saldo_ledger;
do $$
declare
  command text;
begin
  foreach command in array array['record_opening', 'close_account'] loop
    execute format('grant execute on function private.%I(jsonb) to authenticated', command);
    execute format('alter function private.%I(jsonb) owner to saldo_ledger', command);
    execute format(
      'create function public.%1$I(request jsonb) returns jsonb language sql set search_path = ''''
         as $body$ select private.%1$I(request) $body$', command);
    execute format('grant execute on function public.%I(jsonb) to authenticated', command);
  end loop;
end
$$;
revoke create on schema private from saldo_ledger;
