-- Reglas que proponen una categoría y turnos de sincronización. Ninguna clasifica ni registra nada por sí sola.

/* -------------------------------------------------- Reglas */

-- Rige la última versión de cada regla. La primera la crea.
create table public.category_rules (
  command_id     uuid primary key,
  owner_id       uuid not null references public.owners,
  rule_id        uuid not null,
  version        integer not null check (version > 0),
  contains       private.label not null check (char_length(contains) between 3 and 60),
  direction      text check (direction in ('in', 'out')),
  institution_id text check (
    char_length(institution_id) <= 40 and institution_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  account_id     uuid,
  category_id    uuid not null,
  enabled        boolean not null,
  recorded_at    timestamptz not null default clock_timestamp(),
  unique (rule_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (account_id, owner_id) references public.accounts (id, owner_id),
  foreign key (category_id, owner_id) references public.categories (id, owner_id)
);
create index category_rules_owner on public.category_rules (owner_id);
create index category_rules_account on public.category_rules (account_id, owner_id);
create index category_rules_category on public.category_rules (category_id, owner_id);

create function private.rule_json(rule public.category_rules) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'contains', rule.contains, 'direction', rule.direction, 'institutionId', rule.institution_id,
    'accountId', rule.account_id, 'categoryId', rule.category_id, 'enabled', rule.enabled)
$$;

/* Lo pedido al guardarla: la primera versión no traía identificador. */
create function private.rule_content(rule public.category_rules) returns jsonb
language sql immutable set search_path = ''
as $$
  select private.rule_json(rule) || jsonb_build_object('ruleId', case when rule.version > 1 then rule.rule_id end)
$$;

create function private.save_category_rule(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  category public.categories;
  saved public.category_rules;
  response jsonb;
begin
  perform private.require_keys(
    request, 'idempotency', 'ruleId', 'contains', 'direction', 'institutionId', 'accountId', 'categoryId', 'enabled');
  context := private.begin_command(request -> 'idempotency', 'save_category_rule', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  if request -> 'ruleId' = 'null' then
    saved.rule_id := gen_random_uuid();
    saved.version := 1;
  else
    saved.rule_id := private.read_uuid(request -> 'ruleId');
    select max(previous.version) + 1 into saved.version from public.category_rules previous
    where previous.rule_id = saved.rule_id and previous.owner_id = context.owner_id;
    if saved.version is null then
      perform private.fail('not_found', 'rule');
    end if;
  end if;
  if jsonb_typeof(request -> 'enabled') <> 'boolean' then
    perform private.fail('invalid_input', 'enabled');
  end if;
  saved.enabled := (request -> 'enabled')::boolean;
  if request -> 'accountId' <> 'null' then
    saved.account_id := (private.owned_account(context.owner_id, private.read_uuid(request -> 'accountId'))).id;
  end if;
  select * into category from public.categories owned
  where owned.id = private.read_uuid(request -> 'categoryId') and owned.owner_id = context.owner_id;
  if not found then
    perform private.fail('not_found', 'category');
  elsif saved.enabled and category.archived_at is not null then
    perform private.fail('invalid_input', 'archived_category');
  end if;

  response := private.record_command(context, saved.rule_id, jsonb_build_object('ruleId', saved.rule_id));
  insert into public.category_rules (
    command_id, owner_id, rule_id, version, contains, direction, institution_id, account_id, category_id, enabled
  ) values (
    context.command_id, context.owner_id, saved.rule_id, saved.version, private.read_label(request -> 'contains'),
    request ->> 'direction', request ->> 'institutionId', saved.account_id, category.id, saved.enabled
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.rule_content(saved));
  return response;
exception
  when unique_violation then raise;
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Reglas vigentes, en el orden en que se crearon. Una con la categoría archivada llega desactivada. */
create function private.current_rules(owner uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(
    private.rule_json(latest.rule) || jsonb_build_object(
      'id', (latest.rule).rule_id, 'enabled', (latest.rule).enabled and category.archived_at is null)
    order by latest.created_at, (latest.rule).rule_id), '[]')
  from (
    select distinct on (rule.rule_id) rule, min(rule.recorded_at) over (partition by rule.rule_id) as created_at
    from public.category_rules rule where rule.owner_id = owner
    order by rule.rule_id, rule.version desc
  ) latest
  join public.categories category on category.id = (latest.rule).category_id
$$;

/* -------------------------------------------------- Sincronización */

-- Un turno por fila, numerados dentro de su conexión. Solo el último puede terminar.
create table public.sync_runs (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.owners,
  connection_id uuid not null,
  source        text not null check (source in ('email', 'api')),
  number        integer not null check (number > 0),
  started_at    timestamptz not null,
  unique (connection_id, number),
  unique (id, owner_id),
  foreign key (owner_id, connection_id, source) references public.connections (owner_id, id, source)
);
create index sync_runs_connection on public.sync_runs (owner_id, connection_id, source);

-- Cómo terminó. Un turno sin resultado sigue en curso o venció.
create table public.sync_results (
  sync_id     uuid primary key,
  owner_id    uuid not null references public.owners,
  reason      text check (reason in ('unavailable', 'unauthorized', 'rejected')),
  cursor      text check (char_length(cursor) between 1 and 500),
  gap_from    date,
  gap_to      date check (gap_to >= gap_from),
  ignored     integer check (ignored >= 0),
  unreadable  integer check (unreadable >= 0),
  finished_at timestamptz not null default clock_timestamp(),
  check ((gap_from is null) = (gap_to is null)),
  check (case when reason is null
    then num_nulls(cursor, ignored, unreadable) = 0
    else num_nonnulls(cursor, gap_from, ignored, unreadable) = 0 end),
  foreign key (sync_id, owner_id) references public.sync_runs (id, owner_id)
);
create index sync_results_owner on public.sync_results (owner_id);

select private.protect_history(item) from unnest(array[
  'public.category_rules', 'public.sync_runs', 'public.sync_results'
]::regclass[]) item;

/* El turno más reciente de una conexión, con su resultado si terminó. */
create function private.latest_run(connection uuid, out run public.sync_runs, out result public.sync_results)
language sql stable set search_path = ''
as $$
  select run, result from public.sync_runs run left join public.sync_results result on result.sync_id = run.id
  where run.connection_id = connection order by run.number desc limit 1
$$;

/* La última sincronización completa: hasta dónde se leyó. */
create function private.latest_sync(connection uuid) returns public.sync_results
language sql stable set search_path = ''
as $$
  select result.* from public.sync_runs run join public.sync_results result on result.sync_id = run.id
  where run.connection_id = connection and result.reason is null order by run.number desc limit 1
$$;

create function private.sync_running(run public.sync_runs, result public.sync_results, at timestamptz) returns boolean
language sql immutable set search_path = ''
as $$ select run.id is not null and result.sync_id is null and run.started_at > at - interval '5 minutes' $$;

create function private.instant(moment timestamptz) returns text
language sql immutable set search_path = ''
as $$ select to_char(moment at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') $$;

create function private.start_sync(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
  connection public.connections;
  latest record;
  completed public.sync_results;
  -- Después del bloqueo: mientras se espera, otro turno puede haber empezado.
  moment timestamptz;
  started public.sync_runs;
begin
  perform private.require_keys(request, 'connection');
  owner := private.lock_owner();
  connection := private.import_connection(owner, request -> 'connection');
  moment := clock_timestamp();
  select * into latest from private.latest_run(connection.id);
  if private.sync_running(latest.run, latest.result, moment) then
    perform private.fail('sync_in_progress');
  end if;
  insert into public.sync_runs (owner_id, connection_id, source, number, started_at)
  values (owner, connection.id, connection.source, coalesce((latest.run).number, 0) + 1, moment) returning * into started;
  completed := private.latest_sync(connection.id);
  return jsonb_build_object(
    'connectionId', connection.id, 'syncId', started.id, 'cursor', completed.cursor,
    'lastSyncedAt', private.instant(completed.finished_at));
exception
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.sync_content(result public.sync_results) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('syncId', result.sync_id) || case when result.reason is null then jsonb_build_object(
    'result', 'completed', 'cursor', result.cursor, 'ignored', result.ignored, 'unreadable', result.unreadable,
    'gap', case when result.gap_from is not null then jsonb_build_object('from', result.gap_from, 'to', result.gap_to) end)
  else jsonb_build_object('result', 'failed', 'reason', result.reason) end
$$;

create function private.finish_sync(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  completed boolean := private.read_text(request -> 'result', '^(completed|failed)$') = 'completed';
  owner uuid;
  run public.sync_runs;
  saved public.sync_results;
  latest record;
begin
  if completed then
    perform private.require_keys(request, 'result', 'syncId', 'cursor', 'gap', 'ignored', 'unreadable');
  else
    perform private.require_keys(request, 'result', 'syncId', 'reason');
  end if;
  owner := private.lock_owner();
  select * into run from public.sync_runs owned
  where owned.id = private.read_uuid(request -> 'syncId') and owned.owner_id = owner;
  if not found then
    perform private.fail('not_found', 'sync');
  end if;
  select * into saved from public.sync_results known where known.sync_id = run.id;
  if found then
    if private.sync_content(saved) <> request then
      perform private.fail('idempotency_conflict');
    end if;
    return jsonb_build_object('outcome', 'replayed', 'connectionId', run.connection_id);
  end if;
  select * into latest from private.latest_run(run.connection_id);
  if (latest.run).id <> run.id then
    perform private.fail('stale_position');
  end if;

  if completed and request -> 'gap' <> 'null' then
    perform private.require_keys(request -> 'gap', 'from', 'to');
    saved.gap_from := private.read_date(request #> '{gap,from}');
    saved.gap_to := private.read_date(request #> '{gap,to}');
  end if;
  if completed then
    saved.cursor := private.read_text(request -> 'cursor', '');
    saved.ignored := private.read_integer(request -> 'ignored', 0, 999999999);
    saved.unreadable := private.read_integer(request -> 'unreadable', 0, 999999999);
  else
    saved.reason := private.read_text(request -> 'reason', '');
  end if;
  insert into public.sync_results (sync_id, owner_id, reason, cursor, gap_from, gap_to, ignored, unreadable)
  values (
    run.id, owner, saved.reason, saved.cursor, saved.gap_from, saved.gap_to, saved.ignored, saved.unreadable);
  return jsonb_build_object('outcome', 'created', 'connectionId', run.connection_id);
exception
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Una conexión con lo último que se supo de ella. Los archivos no se sincronizan. */
create function private.connection_json(connection public.connections) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', connection.id, 'channel', connection.source, 'provider', connection.provider,
    'lastSyncedAt', private.instant(completed.finished_at),
    'attempt', case when (latest.run).id is not null and ((latest.result).sync_id is null or (latest.result).reason is not null)
      then jsonb_build_object('startedAt', private.instant((latest.run).started_at), 'state', case
        when private.sync_running(latest.run, latest.result, now()) then 'running'
        -- Venció sin terminar: el proceso se interrumpió.
        else coalesce((latest.result).reason, 'unavailable') end) end,
    'gaps', (
      select coalesce(jsonb_agg(jsonb_build_object('from', gap.gap_from, 'to', gap.gap_to) order by gap.number), '[]')
      from (
        select run.number, result.gap_from, result.gap_to from public.sync_runs run
        join public.sync_results result on result.sync_id = run.id
        where run.connection_id = connection.id and result.gap_from is not null order by run.number desc limit 20
      ) gap),
    'skipped', case when completed.sync_id is not null
      then jsonb_build_object('ignored', completed.ignored, 'unreadable', completed.unreadable) end
  )
  from private.latest_sync(connection.id) completed, private.latest_run(connection.id) latest
$$;

grant execute on function
  private.rule_content(public.category_rules), private.sync_content(public.sync_results)
to saldo_ledger;
grant execute on function
  private.rule_json(public.category_rules), private.current_rules(uuid), private.latest_run(uuid),
  private.latest_sync(uuid), private.sync_running(public.sync_runs, public.sync_results, timestamptz),
  private.instant(timestamptz), private.connection_json(public.connections)
to authenticated, saldo_ledger;

select private.publish_command(command) from unnest(array['save_category_rule', 'start_sync', 'finish_sync']) command;
