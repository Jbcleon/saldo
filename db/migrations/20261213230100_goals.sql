-- Metas y reservas. Reservar es apartar, no mover: no escribe asientos ni cambia saldos.

-- Los datos de una meta están en su última versión, y su estado, en el último de `goal_statuses`.
create table public.goals (
  id          uuid primary key,
  owner_id    uuid not null references public.owners,
  command_id  uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (id, owner_id),
  foreign key (command_id, owner_id) references private.commands (id, owner_id)
);
create index goals_owner on public.goals (owner_id);

create table public.goal_versions (
  command_id           uuid primary key,
  owner_id             uuid not null references public.owners,
  goal_id              uuid not null,
  version              integer not null check (version > 0),
  name                 private.label not null,
  target_unit          text references public.units,
  target               bigint check (target > 0),
  target_on            date,
  -- Obligación que va a pagar, como máximo una: un gasto recurrente, o una tarjeta o un crédito.
  covers_recurrence_id uuid,
  covers_account_id    uuid,
  recorded_at          timestamptz not null default clock_timestamp(),
  unique (goal_id, version),
  check ((target is null) = (target_unit is null)),
  check (covers_recurrence_id is null or covers_account_id is null),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (goal_id, owner_id) references public.goals (id, owner_id),
  foreign key (covers_recurrence_id, owner_id) references public.recurrences (id, owner_id),
  foreign key (covers_account_id, owner_id) references public.accounts (id, owner_id)
);
create index goal_versions_owner on public.goal_versions (owner_id);
create index goal_versions_recurrence on public.goal_versions (covers_recurrence_id, owner_id);
create index goal_versions_account on public.goal_versions (covers_account_id, owner_id);

-- Una meta nace activa, sin una fila aquí.
create table public.goal_statuses (
  command_id  uuid primary key,
  owner_id    uuid not null references public.owners,
  goal_id     uuid not null,
  version     integer not null check (version > 0),
  status      text not null check (status in ('active', 'completed', 'cancelled')),
  -- Día en Santiago en que tomó este estado. Repetirlo conserva la fecha.
  closed_on   date,
  recorded_at timestamptz not null,
  unique (goal_id, version),
  check ((status = 'active') = (closed_on is null)),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (goal_id, owner_id) references public.goals (id, owner_id)
);
create index goal_statuses_owner on public.goal_statuses (owner_id);

-- Total apartado de una cuenta para una meta. Rige la última versión; cero lo libera. Completar o cancelar una meta libera
-- todas sus cuentas con un solo comando.
create table public.goal_reserves (
  command_id     uuid not null,
  owner_id       uuid not null references public.owners,
  goal_id        uuid not null,
  account_id     uuid not null,
  unit           text not null,
  version        integer not null check (version > 0),
  amount         bigint not null check (amount >= 0),
  -- Versión del estado de la meta que regía: ordena reservas y cierres sin depender del reloj.
  status_version integer not null check (status_version >= 0),
  recorded_at    timestamptz not null default clock_timestamp(),
  primary key (command_id, account_id),
  unique (goal_id, account_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (goal_id, owner_id) references public.goals (id, owner_id),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index goal_reserves_owner on public.goal_reserves (owner_id);
create index goal_reserves_account on public.goal_reserves (account_id, owner_id, unit);

select private.protect_history(item) from unnest(array[
  'public.goals', 'public.goal_versions', 'public.goal_statuses', 'public.goal_reserves'
]::regclass[]) item;

/* -------------------------------------------------- Lectura */

create function private.current_goals(owner uuid) returns setof public.goal_versions
language sql stable set search_path = ''
as $$
  select distinct on (goal.goal_id) goal.* from public.goal_versions goal where goal.owner_id = owner
  order by goal.goal_id, goal.version desc
$$;

create function private.goal_status(goal uuid, out status text, out closed_on date, out version integer)
language sql stable set search_path = ''
as $$
  select latest.status, latest.closed_on, latest.version from (
    select saved.status, saved.closed_on, saved.version from public.goal_statuses saved where saved.goal_id = goal
    union all select 'active', null, 0
  ) latest
  order by latest.version desc limit 1
$$;

create function private.current_reserves(owner uuid) returns setof public.goal_reserves
language sql stable set search_path = ''
as $$
  select * from (
    select distinct on (reserve.goal_id, reserve.account_id) reserve.* from public.goal_reserves reserve
    where reserve.owner_id = owner
    order by reserve.goal_id, reserve.account_id, reserve.version desc
  ) latest
  where latest.amount > 0
$$;

create function private.goal_json(goal public.goal_versions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'name', goal.name, 'target', private.optional_money(goal.target_unit, goal.target), 'targetOn', goal.target_on,
    'covers', case
      when goal.covers_recurrence_id is not null
        then jsonb_build_object('kind', 'recurrence', 'recurrenceId', goal.covers_recurrence_id)
      when goal.covers_account_id is not null
        then jsonb_build_object('kind', 'debt', 'accountId', goal.covers_account_id)
    end
  )
$$;

/* -------------------------------------------------- Comandos */

create function private.goal_content(saved public.goal_versions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('goalId', (
    select goal.id from public.goals goal where goal.id = saved.goal_id and goal.command_id <> saved.command_id
  )) || private.goal_json(saved)
$$;

create function private.goal_status_content(saved public.goal_statuses) returns jsonb
language sql immutable set search_path = ''
as $$ select jsonb_build_object('goalId', saved.goal_id, 'status', saved.status) $$;

create function private.reserve_content(saved public.goal_reserves) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'goalId', saved.goal_id, 'accountId', saved.account_id, 'amount', private.money_json(saved.unit, saved.amount))
$$;

create function private.owned_goal(owner uuid, goal uuid) returns public.goal_versions
language plpgsql stable set search_path = ''
as $$
declare
  result public.goal_versions;
begin
  select * into result from private.current_goals(owner) current where current.goal_id = goal;
  if not found then
    perform private.fail('not_found', 'goal');
  end if;
  return result;
end
$$;

create function private.require_active(goal uuid) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if (private.goal_status(goal)).status <> 'active' then
    perform private.fail('invalid_input', 'goal_not_active');
  end if;
end
$$;

/* Dos metas activas no comparten nombre. */
create function private.require_free_name(owner uuid, goal uuid, wanted text) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if exists (
    select from private.current_goals(owner) other
    where other.goal_id is distinct from goal and lower(other.name) = lower(wanted)
      and (private.goal_status(other.goal_id)).status = 'active'
  ) then
    perform private.fail('duplicated_name');
  end if;
end
$$;

/* Crea una meta o reemplaza todos los datos de una activa. */
create function private.save_goal(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  goal uuid;
  target private.money;
  target_on date;
  covers jsonb := request -> 'covers';
  recurrence public.recurrences;
  debt public.accounts;
  saved public.goal_versions;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'goalId', 'name', 'target', 'targetOn', 'covers');
  context := private.begin_command(request -> 'idempotency', 'save_goal', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  if request -> 'goalId' <> 'null' then
    goal := (private.owned_goal(context.owner_id, private.read_uuid(request -> 'goalId'))).goal_id;
    perform private.require_active(goal);
  end if;
  if request -> 'target' <> 'null' then
    target := private.read_positive_money(request -> 'target');
  end if;
  if request -> 'targetOn' <> 'null' then
    target_on := private.read_date(request -> 'targetOn');
  end if;
  if covers ->> 'kind' = 'recurrence' then
    recurrence := private.owned_recurrence(context.owner_id, private.read_uuid(covers -> 'recurrenceId'));
    if recurrence.kind <> 'expense' then
      perform private.fail('invalid_input', 'covers');
    end if;
  elsif covers ->> 'kind' = 'debt' then
    debt := private.owned_account(context.owner_id, private.read_uuid(covers -> 'accountId'));
    if debt.class <> 'liability' then
      perform private.fail('invalid_input', 'covers');
    end if;
  end if;
  perform private.require_free_name(context.owner_id, goal, private.read_label(request -> 'name'));

  if goal is null then
    goal := gen_random_uuid();
    response := private.record_command(context, goal, jsonb_build_object('goalId', goal));
    insert into public.goals (id, owner_id, command_id) values (goal, context.owner_id, context.command_id);
  else
    response := private.record_command(context, goal, jsonb_build_object('goalId', goal));
  end if;
  insert into public.goal_versions (
    command_id, owner_id, goal_id, version, name, target_unit, target, target_on, covers_recurrence_id,
    covers_account_id
  ) values (
    context.command_id, context.owner_id, goal,
    (select coalesce(max(previous.version), 0) + 1 from public.goal_versions previous where previous.goal_id = goal),
    private.read_label(request -> 'name'), target.unit, target.minor, target_on, recurrence.id, debt.id
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.goal_content(saved));
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Completa, cancela o reactiva. Dejar de estar activa libera sus reservas aquí mismo; reactivarla no las recupera. */
create function private.set_goal_status(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  goal public.goal_versions;
  previous record;
  wanted text;
  moment timestamptz;
  saved public.goal_statuses;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'goalId', 'status');
  context := private.begin_command(request -> 'idempotency', 'set_goal_status', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  -- Recién aquí, porque begin_command espera a los demás comandos del propietario.
  moment := clock_timestamp();
  goal := private.owned_goal(context.owner_id, private.read_uuid(request -> 'goalId'));
  wanted := private.read_text(request -> 'status', '^(active|completed|cancelled)$');
  previous := private.goal_status(goal.goal_id);
  if wanted = 'active' then
    perform private.require_free_name(context.owner_id, goal.goal_id, goal.name);
  end if;

  response := private.record_command(context, goal.goal_id, jsonb_build_object('goalId', goal.goal_id));
  insert into public.goal_statuses (command_id, owner_id, goal_id, version, status, closed_on, recorded_at)
  values (
    context.command_id, context.owner_id, goal.goal_id,
    previous.version + 1, wanted,
    case wanted
      when 'active' then null
      when previous.status then previous.closed_on
      else (moment at time zone 'America/Santiago')::date
    end,
    moment
  ) returning * into saved;
  if wanted <> 'active' then
    insert into public.goal_reserves (command_id, owner_id, goal_id, account_id, unit, version, amount, status_version)
    select context.command_id, context.owner_id, reserve.goal_id, reserve.account_id, reserve.unit, reserve.version + 1, 0,
      saved.version
    from private.current_reserves(context.owner_id) reserve where reserve.goal_id = goal.goal_id;
  end if;
  perform private.require_same(request - 'idempotency', private.goal_status_content(saved));
  return response;
exception
  when unique_violation then raise;
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/*
 * Fija el total apartado de una cuenta para una meta. Solo un aumento exige que alcance el saldo: reducir siempre se permite,
 * también con la cuenta cerrada o con reservas que ya superan lo que hay.
 */
create function private.set_reserve(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  goal public.goal_versions;
  account public.accounts;
  saved public.goal_reserves;
  amount bigint;
  reserved record;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'goalId', 'accountId', 'amount');
  context := private.begin_command(request -> 'idempotency', 'set_reserve', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  goal := private.owned_goal(context.owner_id, private.read_uuid(request -> 'goalId'));
  perform private.require_active(goal.goal_id);
  account := private.owned_account(context.owner_id, private.read_uuid(request -> 'accountId'));
  if account.product_kind not in ('checking', 'demand', 'cash', 'savings', 'investment') then
    perform private.fail('invalid_input', 'product_kind');
  end if;
  amount := private.read_card_amount(request -> 'amount', account.unit);
  select coalesce(sum(reserve.amount) filter (where reserve.goal_id = goal.goal_id), 0) as own,
    coalesce(sum(reserve.amount) filter (where reserve.goal_id <> goal.goal_id), 0) as others
  into reserved
  from private.current_reserves(context.owner_id) reserve where reserve.account_id = account.id;
  if amount > reserved.own then
    if account.closed_on is not null then
      perform private.fail('account_closed');
    elsif not private.opening_known(account.id) then
      perform private.fail('balance_unknown');
    elsif reserved.others + amount > (select position.quantity from private.position_of(account.id) position) then
      perform private.fail('invalid_input', 'exceeds_balance');
    end if;
  end if;

  response := private.record_command(context, goal.goal_id, jsonb_build_object('goalId', goal.goal_id));
  insert into public.goal_reserves (command_id, owner_id, goal_id, account_id, unit, version, amount, status_version)
  values (
    context.command_id, context.owner_id, goal.goal_id, account.id, account.unit,
    (select coalesce(max(previous.version), 0) + 1 from public.goal_reserves previous
      where previous.goal_id = goal.goal_id and previous.account_id = account.id),
    amount, (private.goal_status(goal.goal_id)).version
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.reserve_content(saved));
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

grant execute on function
  private.current_goals(uuid), private.current_reserves(uuid), private.goal_json(public.goal_versions),
  private.goal_status(uuid)
to authenticated, saldo_ledger;
grant execute on function
  private.goal_content(public.goal_versions), private.reserve_content(public.goal_reserves),
  private.goal_status_content(public.goal_statuses), private.owned_goal(uuid, uuid), private.require_active(uuid),
  private.require_free_name(uuid, uuid, text)
to saldo_ledger;

select private.publish_command(command) from unnest(array['save_goal', 'set_goal_status', 'set_reserve']) command;
