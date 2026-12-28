-- Evidencia conciliada. Se usa para consultas y análisis, fuera del ledger.
create table public.statement_history (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owners,
  account_id uuid not null,
  counter_account_id uuid,
  unit text not null default 'CLP' check (unit = 'CLP'),
  source_key text not null check (char_length(source_key) between 1 and 120),
  bank_date date not null,
  source_position integer not null check (source_position > 0),
  description private.label not null,
  amount bigint not null check (amount <> 0 and amount > '-9223372036854775808'::bigint),
  treatment text not null check (treatment in ('expense', 'income', 'own_transfer', 'unclassified')),
  check (treatment <> 'expense' or amount < 0),
  check (treatment <> 'income' or amount > 0),
  check ((counter_account_id is not null) = (treatment = 'own_transfer')),
  check (counter_account_id is distinct from account_id),
  unique (owner_id, account_id, source_key),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit),
  foreign key (counter_account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);

create index statement_history_order on public.statement_history (owner_id, bank_date desc, source_position desc, id desc);
create index statement_history_counter on public.statement_history (owner_id, counter_account_id);
select private.protect_history('public.statement_history');
revoke insert on public.statement_history from saldo_ledger;
drop policy ledger_insert on public.statement_history;

create function private.statement_history_check_accounts() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if exists (
    select from public.accounts a
    where a.owner_id = new.owner_id and a.id in (new.account_id, new.counter_account_id)
      and (a.product_kind is null or a.product_kind not in ('checking', 'demand'))
  ) then
    perform private.fail('invalid_input', 'account');
  end if;
  return new;
end
$$;

revoke all on function private.statement_history_check_accounts() from public, anon, authenticated, service_role;
create trigger statement_history_accounts before insert on public.statement_history
  for each row execute function private.statement_history_check_accounts();

create function public.list_statement_history(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
  anchor public.statement_history;
  size integer := private.read_integer(request -> 'limit', 1, 100);
  items jsonb;
begin
  perform private.require_owner();
  if request ->> 'cursor' is not null then
    select * into anchor from public.statement_history h
    where h.owner_id = owner and h.id = (request ->> 'cursor')::uuid;
    if not found then perform private.fail('invalid_input', 'cursor'); end if;
  end if;
  select coalesce(jsonb_agg(item order by bank_date desc, source_position desc, id desc), '[]'::jsonb)
  into items
  from (
    select h.bank_date, h.source_position, h.id, jsonb_build_object(
      'id', h.id, 'occurredOn', h.bank_date, 'description', h.description,
      'accountName', a.name, 'counterAccountName', c.name, 'treatment', h.treatment,
      'amount', private.money_json(h.unit, h.amount)
    ) as item
    from public.statement_history h
    join public.accounts a on a.id = h.account_id
    left join public.accounts c on c.id = h.counter_account_id
    where h.owner_id = owner
      and (request ->> 'accountId' is null or h.account_id = (request ->> 'accountId')::uuid)
      and (request ->> 'from' is null or h.bank_date >= (request ->> 'from')::date)
      and (request ->> 'to' is null or h.bank_date <= (request ->> 'to')::date)
      and (request ->> 'search' is null or strpos(lower(h.description), lower(request ->> 'search')) > 0)
      and (anchor.id is null or (h.bank_date, h.source_position, h.id) <
                                (anchor.bank_date, anchor.source_position, anchor.id))
    order by h.bank_date desc, h.source_position desc, h.id desc
    limit size + 1
  ) as page;
  if jsonb_array_length(items) > size then
    items := items - size;
    return jsonb_build_object('items', items, 'nextCursor', items -> (size - 1) -> 'id');
  end if;
  return jsonb_build_object('items', items, 'nextCursor', null);
end
$$;

create function public.statement_history_totals(request jsonb) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'income', coalesce(sum(amount) filter (where treatment = 'income'), 0)::text,
    'expense', coalesce(sum(-amount) filter (where treatment = 'expense'), 0)::text
  )
  from public.statement_history
  where owner_id = private.current_owner()
    and bank_date between (request ->> 'from')::date
      and (date_trunc('month', (request ->> 'to')::date::timestamp) + interval '1 month - 1 day')::date;
$$;

revoke all on function public.list_statement_history(jsonb), public.statement_history_totals(jsonb)
  from public, anon, service_role;
grant execute on function public.list_statement_history(jsonb), public.statement_history_totals(jsonb) to authenticated;

-- Incluye el historial en la exportación del propietario.
grant create on schema private to saldo_ledger;
do $export_update$
declare definition text; migration_role name := current_user;
begin
  definition := pg_get_functiondef('private.export_space(jsonb)'::regprocedure);
  if position('''detected_imports'',''detection_receipts''' in definition) = 0 then
    raise exception 'Revisar contrato de exportación';
  end if;
  definition := replace(definition, '''detected_imports'',''detection_receipts''',
    '''detected_imports'',''detection_receipts'',''statement_history''');
  execute 'set local role saldo_ledger';
  execute definition;
  execute format('set local role %I', migration_role);
end
$export_update$;
revoke create on schema private from saldo_ledger;

-- En instalaciones con respaldo configurado, actualizar el catálogo y su versión en la misma transacción.
do $backup_update$
declare
  snapshot regprocedure := to_regprocedure('backup_api.snapshot()');
  definition text;
  migration_role name := current_user;
begin
  if snapshot is null then return; end if;

  definition := pg_get_functiondef(snapshot);
  if position('''public.detection_receipts''' in definition) = 0
    or position('''20261226175900_delete_isolated_accounts.sql''' in definition) = 0 then
    raise exception 'Revisar el catálogo del respaldo del propietario';
  end if;

  grant select on public.statement_history to saldo_backup_reader;
  if position('backup_api.configuration' in definition) > 0 then
    create policy backup_snapshot_read on public.statement_history for select to saldo_backup_reader
      using (owner_id = (select owner_id from backup_api.configuration where singleton));
  else
    create policy backup_snapshot_read on public.statement_history for select to saldo_backup_reader using (true);
  end if;
  grant create on schema backup_api to saldo_backup_reader;
  execute 'set local role saldo_backup_reader';
  execute replace(
    replace(definition, '''public.detection_receipts''', '''public.detection_receipts'',''public.statement_history'''),
    '''20261226175900_delete_isolated_accounts.sql''', '''20261228010000_statement_history.sql''');
  execute format('set local role %I', migration_role);
  revoke create on schema backup_api from saldo_backup_reader;
end
$backup_update$;
