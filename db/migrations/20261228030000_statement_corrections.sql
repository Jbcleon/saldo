-- Rectificaciones de presentación sobre evidencia de cartola. Conserva la fila bancaria original.
alter table public.statement_history add unique (id, owner_id, treatment, amount);

create table public.statement_corrections (
  owner_id uuid not null references public.owners,
  statement_id uuid not null,
  version integer not null check (version > 0),
  source_treatment text not null default 'unclassified' check (source_treatment = 'unclassified'),
  source_amount bigint not null,
  resolution text not null check (resolution in ('exclude', 'interest', 'shared_reimbursement')),
  interest_amount bigint,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (statement_id, version),
  foreign key (statement_id, owner_id, source_treatment, source_amount)
    references public.statement_history (id, owner_id, treatment, amount),
  check (
    case resolution
      when 'interest' then interest_amount is not null and interest_amount > 0 and interest_amount <= source_amount
      when 'shared_reimbursement' then interest_amount is null and source_amount > 0
      else interest_amount is null
    end
  )
);
create index statement_corrections_owner on public.statement_corrections (owner_id);
select private.protect_history('public.statement_corrections');
revoke insert on public.statement_corrections from saldo_ledger;
drop policy ledger_insert on public.statement_corrections;

create view private.visible_statement_history with (security_invoker = true) as
select
  h.id, h.owner_id, h.account_id, h.counter_account_id, h.unit, h.bank_date, h.source_position,
  case latest.resolution
    when 'interest' then 'Intereses de ahorro'
    else h.description::text
  end as description,
  coalesce(latest.resolution, h.treatment) as treatment,
  coalesce(latest.interest_amount, h.amount) as amount
from public.statement_history h
left join lateral (
  select correction.resolution, correction.interest_amount
  from public.statement_corrections correction
  where correction.owner_id = h.owner_id and correction.statement_id = h.id
  order by correction.version desc limit 1
) latest on true
where latest.resolution is distinct from 'exclude';

revoke all on private.visible_statement_history from public, anon, service_role;
grant select on private.visible_statement_history to authenticated;

create or replace function public.list_statement_history(request jsonb) returns jsonb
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
    from private.visible_statement_history h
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

create or replace function public.statement_history_totals(request jsonb) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'income', coalesce(sum(amount) filter (where treatment in ('income', 'interest')), 0)::text,
    'expense', coalesce(sum(-amount) filter (where treatment = 'expense'), 0)::text
  )
  from private.visible_statement_history
  where owner_id = private.current_owner()
    and bank_date between (request ->> 'from')::date
      and (date_trunc('month', (request ->> 'to')::date::timestamp) + interval '1 month - 1 day')::date;
$$;

-- Incluye el historial en la exportación del propietario.
grant create on schema private to saldo_ledger;
do $export_update$
declare definition text; migration_role name := current_user;
begin
  definition := pg_get_functiondef('private.export_space(jsonb)'::regprocedure);
  if position('''statement_history'',''statement_categories''' in definition) = 0 then
    raise exception 'Revisar contrato de exportación';
  end if;
  definition := replace(definition, '''statement_history'',''statement_categories''',
    '''statement_history'',''statement_categories'',''statement_corrections''');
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
  if position('''public.statement_categories''' in definition) = 0
    or position('''20261228020000_statement_categories.sql''' in definition) = 0 then
    raise exception 'Revisar el catálogo del respaldo del propietario';
  end if;

  grant select on public.statement_corrections to saldo_backup_reader;
  if position('backup_api.configuration' in definition) > 0 then
    create policy backup_snapshot_read on public.statement_corrections for select to saldo_backup_reader
      using (owner_id = (select owner_id from backup_api.configuration where singleton));
  else
    create policy backup_snapshot_read on public.statement_corrections for select to saldo_backup_reader using (true);
  end if;
  grant create on schema backup_api to saldo_backup_reader;
  execute 'set local role saldo_backup_reader';
  execute replace(
    replace(definition, '''public.statement_categories''', '''public.statement_categories'',''public.statement_corrections'''),
    '''20261228020000_statement_categories.sql''', '''20261228030000_statement_corrections.sql''');
  execute format('set local role %I', migration_role);
  revoke create on schema backup_api from saldo_backup_reader;
end
$backup_update$;
