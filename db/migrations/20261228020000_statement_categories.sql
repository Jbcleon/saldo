-- Versiones de la clasificación de gastos de cartola. No escribe en el ledger.
alter table public.statement_history add unique (id, owner_id);

create table public.statement_categories (
  owner_id uuid not null references public.owners,
  statement_id uuid not null,
  version integer not null check (version > 0),
  category_id uuid,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (statement_id, version),
  foreign key (statement_id, owner_id) references public.statement_history (id, owner_id),
  foreign key (category_id, owner_id) references public.categories (id, owner_id)
);
create index statement_categories_owner on public.statement_categories (owner_id);
create index statement_categories_category on public.statement_categories (category_id, owner_id);
select private.protect_history('public.statement_categories');

create function private.classify_statement_expense(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.lock_owner();
  target uuid := private.read_uuid(request -> 'statementId');
  category uuid := case when request -> 'categoryId' = 'null'::jsonb then null
                        else private.read_uuid(request -> 'categoryId') end;
  expected integer := private.read_integer(request -> 'version', 0, 2147483646);
  previous public.statement_categories;
begin
  perform private.require_keys(request, 'statementId', 'categoryId', 'version');
  if not exists (
    select from public.statement_history h where h.id = target and h.owner_id = owner and h.treatment = 'expense'
  ) then perform private.fail('not_found'); end if;
  select * into previous from public.statement_categories
    where statement_id = target and owner_id = owner order by version desc limit 1;
  if category is not distinct from previous.category_id then return '{}'::jsonb; end if;
  if coalesce(previous.version, 0) <> expected then perform private.fail('idempotency_conflict'); end if;
  if category is not null and not exists (
    select from public.categories c where c.id = category and c.owner_id = owner and c.archived_at is null
  ) then perform private.fail('not_found'); end if;
  insert into public.statement_categories(owner_id, statement_id, version, category_id)
    values (owner, target, expected + 1, category);
  return '{}'::jsonb;
end
$$;

select private.publish_command('classify_statement_expense');
revoke all on function public.classify_statement_expense(jsonb) from public, anon, service_role;
do $command_permissions$
declare migration_role name := current_user;
begin
  execute 'set local role saldo_ledger';
  revoke all on function private.classify_statement_expense(jsonb) from public, anon, service_role;
  execute format('set local role %I', migration_role);
end
$command_permissions$;

create function public.get_statement_expense(request jsonb) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', h.id, 'description', h.description, 'date', h.bank_date,
    'account', a.name, 'amount', private.money_json(h.unit, h.amount),
    'version', coalesce(latest.version, 0), 'categoryId', latest.category_id
  )
  from public.statement_history h
  join public.accounts a on a.id = h.account_id
  left join lateral (
    select sc.category_id, sc.version from public.statement_categories sc
    where sc.statement_id = h.id order by sc.version desc limit 1
  ) latest on true
  where h.id = (request ->> 'statementId')::uuid and h.treatment = 'expense'
    and h.owner_id = private.current_owner()
$$;

create function public.list_categorized_statement_history(request jsonb) returns jsonb
language sql stable set search_path = ''
as $$
  with original as materialized (
    select public.list_statement_history(request) as page from private.require_owner()
  )
  select original.page || jsonb_build_object('items', (
    select coalesce(jsonb_agg(item || jsonb_build_object('category', c.name) order by position), '[]')
    from jsonb_array_elements(original.page -> 'items') with ordinality listed(item, position)
    left join lateral (
      select sc.category_id from public.statement_categories sc
      where sc.statement_id = (item ->> 'id')::uuid order by sc.version desc limit 1
    ) latest on true
    left join public.categories c on c.id = latest.category_id
  )) from original
$$;

create function public.statement_expenses_by_category(request jsonb) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('categoryId', category_id, 'minor', total::text)), '[]')
  from (
    select latest.category_id, sum(-h.amount) as total
    from public.statement_history h
    left join lateral (
      select sc.category_id from public.statement_categories sc
      where sc.statement_id = h.id order by sc.version desc limit 1
    ) latest on true
    where h.owner_id = private.current_owner() and h.treatment = 'expense'
      and h.bank_date between (request ->> 'from')::date
        and (date_trunc('month', (request ->> 'to')::date::timestamp) + interval '1 month - 1 day')::date
    group by latest.category_id
  ) totals
$$;

revoke all on function public.get_statement_expense(jsonb), public.list_categorized_statement_history(jsonb),
  public.statement_expenses_by_category(jsonb) from public, anon, service_role;
grant execute on function public.get_statement_expense(jsonb), public.list_categorized_statement_history(jsonb),
  public.statement_expenses_by_category(jsonb) to authenticated;

-- Incluye el historial en la exportación del propietario.
grant create on schema private to saldo_ledger;
do $export_update$
declare definition text; migration_role name := current_user;
begin
  definition := pg_get_functiondef('private.export_space(jsonb)'::regprocedure);
  if position('''detection_receipts'',''statement_history''' in definition) = 0 then
    raise exception 'Revisar contrato de exportación';
  end if;
  definition := replace(definition, '''detection_receipts'',''statement_history''',
    '''detection_receipts'',''statement_history'',''statement_categories''');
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
  if position('''public.statement_history''' in definition) = 0
    or position('''20261228010000_statement_history.sql''' in definition) = 0 then
    raise exception 'Revisar el catálogo del respaldo del propietario';
  end if;

  grant select on public.statement_categories to saldo_backup_reader;
  if position('backup_api.configuration' in definition) > 0 then
    create policy backup_snapshot_read on public.statement_categories for select to saldo_backup_reader
      using (owner_id = (select owner_id from backup_api.configuration where singleton));
  else
    create policy backup_snapshot_read on public.statement_categories for select to saldo_backup_reader using (true);
  end if;
  grant create on schema backup_api to saldo_backup_reader;
  execute 'set local role saldo_backup_reader';
  execute replace(
    replace(definition, '''public.statement_history''', '''public.statement_history'',''public.statement_categories'''),
    '''20261228010000_statement_history.sql''', '''20261228020000_statement_categories.sql''');
  execute format('set local role %I', migration_role);
  revoke create on schema backup_api from saldo_backup_reader;
end
$backup_update$;
