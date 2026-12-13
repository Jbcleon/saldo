-- Comandos. Cada RPC recibe un `jsonb`, corre en una transacción y es la única vía de escritura.

create type private.command_context as (
  command_id uuid, owner_id uuid, base_unit text, name text,
  source text, connection_id uuid, reference text, content_hash bytea, replay jsonb
);

/* -------------------------------------------------- Idempotencia */

create function private.content_hash(command text, content jsonb) returns bytea
language sql immutable set search_path = ''
as $$ select sha256(convert_to(jsonb_build_array(command, content)::text, 'UTF8')) $$;

/*
 * Identifica al propietario por la sesión y serializa sus comandos. `content` es solo lo que se pide: no incluye los
 * saldos leídos ni lo que se deriva de ellos, que cambian entre un intento y otro.
 */
create function private.open_command(key jsonb, command text, content jsonb) returns private.command_context
language plpgsql set search_path = ''
as $$
declare
  context private.command_context;
begin
  context.owner_id := private.current_owner();
  if context.owner_id is null then
    perform private.fail('unauthenticated');
  end if;
  -- Con una instantánea anterior al bloqueo, las comprobaciones verían datos viejos.
  if current_setting('transaction_isolation') <> 'read committed' then
    perform private.fail('unavailable', 'isolation');
  end if;

  perform private.require_keys(key, 'source', 'connectionId', 'reference');
  context.name := command;
  context.source := private.read_text(key -> 'source', '^(manual|file|email|shortcut|api)$');
  context.reference := private.read_text(key -> 'reference', '^.{1,200}$');
  if key -> 'connectionId' <> 'null' then
    context.connection_id := private.read_uuid(key -> 'connectionId');
  elsif context.source <> 'manual' then
    perform private.fail('invalid_input', 'connection_required');
  end if;
  context.content_hash := private.content_hash(command, content);

  perform pg_advisory_xact_lock(hashtextextended(context.owner_id::text, 0));

  select owner.base_unit into context.base_unit from public.owners owner where owner.id = context.owner_id;
  return context;
end
$$;

create function private.check_connection(context private.command_context) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if context.connection_id is not null and not exists (
    select from public.connections connection
    where connection.owner_id = context.owner_id and connection.id = context.connection_id
      and connection.source = context.source and connection.revoked_at is null
  ) then
    perform private.fail('not_found', 'connection');
  end if;
end
$$;

create function private.recorded_command(context private.command_context) returns private.commands
language sql stable set search_path = ''
as $$
  select * from private.commands done
  where done.owner_id = context.owner_id and done.source = context.source
    and done.connection_id is not distinct from context.connection_id and done.reference = context.reference
$$;

/* Busca un reintento del mismo comando. Si lo hay, `replay` trae su resultado original. */
create function private.begin_command(key jsonb, command text, content jsonb) returns private.command_context
language plpgsql set search_path = ''
as $$
declare
  context private.command_context := private.open_command(key, command, content);
  previous private.commands := private.recorded_command(context);
begin
  if previous.id is not null then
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

create function private.record_command(context private.command_context, entity uuid, response jsonb) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  result jsonb := '{"outcome": "created"}' || response;
begin
  insert into private.commands (id, owner_id, source, connection_id, reference, name, content_hash, response)
  values (
    context.command_id, context.owner_id, context.source, context.connection_id, context.reference, context.name,
    context.content_hash, result
  );
  insert into public.audit_events (owner_id, command_id, actor, action, entity_id)
  values (context.owner_id, context.command_id, 'session:' || (select auth.uid()), context.name, entity);
  return result;
end
$$;

/* -------------------------------------------------- Escritura del asiento */

/* Con los comandos del propietario serializados, dos asientos nunca obtienen el mismo número. */
create function private.next_number(owner uuid) returns integer
language sql stable set search_path = ''
as $$ select coalesce(max(entry.number), 0) + 1 from public.journal_entries entry where entry.owner_id = owner $$;

create function private.insert_entry(
  context private.command_context, entry_id uuid, number integer, kind text, occurred_on date, posted_on date,
  description private.label, related_entry uuid, reverses uuid, intent jsonb, entry private.built_entry
) returns void
language plpgsql set search_path = ''
as $$
begin
  insert into public.journal_entries (
    id, owner_id, command_id, number, kind, occurred_on, posted_on, description, book_unit, posting_count,
    related_entry_id, reverses_id, intent, unmeasured_fx, unmeasured_uf
  ) values (
    entry_id, context.owner_id, context.command_id, number, kind, occurred_on, posted_on, description,
    context.base_unit,
    cardinality(entry.movements) + cardinality(entry.adjustments) + cardinality(entry.differences),
    related_entry, reverses, intent, entry.unmeasured_fx, entry.unmeasured_uf
  );
  insert into public.postings (
    entry_id, position, owner_id, account_id, unit, amount, book_amount, fx_rate, fx_date, fx_source, fx_reference,
    fx_provider, valuation
  )
  select entry_id, item.ordinal, context.owner_id,
    coalesce(item.account_id, (
      select nominal.id from public.accounts nominal
      where nominal.owner_id = context.owner_id and nominal.system_role = item.system_role
    )),
    item.unit, item.amount, item.book_amount, (item.fx).rate, (item.fx).quoted_on, (item.fx).source,
    (item.fx).reference, (item.fx).provider, item.valuation
  from unnest(entry.movements || entry.adjustments || entry.differences) with ordinality
    item (account_id, system_role, unit, amount, book_amount, fx, valuation, ordinal);
end
$$;

/* Devoluciones vigentes de un gasto, en la forma del contrato. `otherBook` solo existía en el contrato anterior. */
create function private.refunded_json(expense uuid, base_unit text) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'amount', private.money_json(movement.unit, refunded.amount),
    'book', private.money_json(base_unit, refunded.book),
    'otherBook', private.money_json(base_unit, 0)
  )
  from private.movement_of(expense) movement, private.refunded_of(expense) refunded
$$;

/*
 * Compara lo que leyó el dominio con los datos vigentes. Corre con los comandos del propietario serializados, así que
 * nada puede cambiar entre esta comprobación y la escritura.
 */
create function private.check_basis(
  context private.command_context, basis jsonb, operation private.operation, number integer
) returns void
language plpgsql stable set search_path = ''
as $$
declare
  expected constant uuid[] := array_remove(array[operation.account_id, operation.to_account_id], null);
  listed uuid[] := '{}';
  item jsonb;
  account private.account_state;
  stale boolean := false;
begin
  perform private.require_keys(basis, 'positions', 'refunded');
  for item in select * from jsonb_array_elements(private.read_array(basis -> 'positions', 1, 2)) loop
    perform private.require_keys(item, 'accountId', 'version');
    if jsonb_typeof(item -> 'version') <> 'number' then
      perform private.fail('invalid_input', 'version');
    end if;
    listed := listed || private.read_uuid(item -> 'accountId');
    account := private.load_account(context.owner_id, listed[cardinality(listed)], number, false);
    stale := stale or (item ->> 'version')::numeric <> account.version;
  end loop;
  if cardinality(listed) <> cardinality(expected) or not (listed @> expected and expected @> listed) then
    perform private.fail('invalid_input', 'positions');
  end if;

  if (operation.related_entry_id is null) <> (basis -> 'refunded' = 'null') then
    perform private.fail('invalid_input', 'refunded');
  elsif operation.related_entry_id is not null then
    perform private.refund_target(context.owner_id, operation.related_entry_id, number);
    perform private.require_keys(basis -> 'refunded', 'amount', 'book', 'otherBook');
    perform private.read_money(value) from jsonb_each(basis -> 'refunded');
    stale := stale or basis -> 'refunded' <> private.refunded_json(operation.related_entry_id, context.base_unit);
  end if;
  if stale then
    perform private.fail('stale_position');
  end if;
end
$$;

/* -------------------------------------------------- Comandos */

/* Lo que decidió el usuario: la huella de una operación, al registrarla y al buscarla. */
create function private.operation_content(source jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'intent', source -> 'intent', 'occurredOn', source -> 'occurredOn', 'postedOn', source -> 'postedOn',
    'description', source -> 'description'
  )
$$;

/*
 * Reconstruye el asiento con los saldos vigentes y solo acepta un borrador idéntico. Un cliente no puede elegir costos,
 * diferencias ni cuentas nominales: si el suyo difiere, uno de los dos calculó mal y no se escribe nada.
 */
create function private.post_journal_entry(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  draft jsonb := request -> 'draft';
  operation private.operation;
  built private.built_entry;
  occurred_on date;
  number integer;
  entry uuid := gen_random_uuid();
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'draft', 'basis');
  perform private.require_keys(
    draft, 'kind', 'occurredOn', 'postedOn', 'description', 'bookUnit', 'postings', 'relatedEntryId', 'intent',
    'unmeasuredFx', 'unmeasuredUf');
  context := private.begin_command(request -> 'idempotency', 'post_journal_entry', private.operation_content(draft));
  if context.replay is not null then
    return context.replay;
  end if;

  operation := private.read_operation(draft -> 'intent');
  occurred_on := private.read_date(draft -> 'occurredOn');
  if draft ->> 'kind' is distinct from operation.type or draft ->> 'bookUnit' is distinct from context.base_unit
    or draft ->> 'relatedEntryId' is distinct from draft #>> '{intent,relatedEntryId}' then
    perform private.fail('invalid_input', 'intent_mismatch');
  end if;
  number := private.next_number(context.owner_id);
  perform private.check_basis(context, request -> 'basis', operation, number);
  built := private.build_operation(context.owner_id, context.base_unit, operation, occurred_on, number, false);
  if draft -> 'postings' <> private.postings_json(built)
    or draft -> 'unmeasuredFx' <> to_jsonb(built.unmeasured_fx)
    or draft -> 'unmeasuredUf' <> to_jsonb(built.unmeasured_uf) then
    perform private.fail('invalid_input', 'noncanonical_postings');
  end if;

  response := private.record_command(context, entry, jsonb_build_object('entryId', entry));
  perform private.insert_entry(
    context, entry, number, operation.type, occurred_on, private.read_date(draft -> 'postedOn'),
    private.read_label(draft -> 'description'), operation.related_entry_id, null, draft -> 'intent', built);
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* El asiento de apertura también se reconstruye: solo se toman del cliente el importe y la cotización. */
create function private.open_account(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  account private.account_state;
  input jsonb := request -> 'account';
  opening jsonb := nullif(request -> 'opening', 'null');
  opened_on date;
  built private.built_entry;
  entry uuid;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'account', 'opening', 'openingKnown');
  context := private.begin_command(request -> 'idempotency', 'open_account', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  perform private.require_keys(input, 'name', 'institution', 'productKind', 'unit', 'openedOn');
  if jsonb_typeof(request -> 'openingKnown') <> 'boolean'
    or (opening is not null and request -> 'openingKnown' = 'false') then
    perform private.fail('invalid_input', 'opening');
  end if;
  if opening is not null then
    entry := gen_random_uuid();
  end if;
  opened_on := private.read_date(input -> 'openedOn');
  account := row(
    gen_random_uuid(), private.read_text(input -> 'unit', '^[A-Z]{3}$'), null, true, 0, 0, 0)::private.account_state;

  response := private.record_command(
    context, account.id, jsonb_build_object('accountId', account.id, 'openingEntryId', entry));
  insert into public.accounts (
    id, owner_id, command_id, product_kind, unit, name, institution, opened_on, opening_known
  ) values (
    account.id, context.owner_id, context.command_id, private.read_text(input -> 'productKind', '^[a-z_]+$'),
    account.unit, private.read_label(input -> 'name'),
    case when input -> 'institution' <> 'null' then private.read_label(input -> 'institution') end,
    opened_on, (request -> 'openingKnown')::boolean
  );
  if opening is not null then
    built := private.build_opening(
      account, context.base_unit, opened_on, private.read_money(opening #> '{postings,0,amount}'),
      case when opening #> '{postings,0,fx}' <> 'null' then private.read_quote(opening #> '{postings,0,fx}') end, false);
    -- Como texto, para no aceptar otra escritura del mismo número: la huella no se podría recalcular desde las filas.
    if opening::text <> jsonb_build_object(
      'kind', 'opening', 'occurredOn', opened_on, 'postedOn', opened_on, 'description', 'Saldo inicial',
      'bookUnit', context.base_unit, 'relatedEntryId', null, 'unmeasuredFx', '[]'::jsonb, 'unmeasuredUf', '[]'::jsonb,
      'postings', jsonb_set(private.postings_json(built), '{0,account}', '{"kind": "opening"}')
    )::text then
      perform private.fail('invalid_input', 'opening_postings');
    end if;
    perform private.insert_entry(
      context, entry, private.next_number(context.owner_id), 'opening', opened_on, opened_on, 'Saldo inicial', null,
      null, null, built);
  end if;
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.reverse_journal_entry(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  original public.journal_entries;
  reversed_on date;
  number integer;
  entry uuid := gen_random_uuid();
  built private.built_entry;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'entryId', 'reversedOn', 'reason');
  context := private.begin_command(request -> 'idempotency', 'reverse_journal_entry', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;

  select * into original from public.journal_entries candidate
  where candidate.id = private.read_uuid(request -> 'entryId') and candidate.owner_id = context.owner_id;
  if not found then
    perform private.fail('not_found', 'entry');
  end if;
  reversed_on := private.read_date(request -> 'reversedOn');
  number := private.next_number(context.owner_id);
  built := private.build_reversal(context.owner_id, context.base_unit, original, reversed_on, number, false);
  response := private.record_command(context, entry, jsonb_build_object('entryId', entry));
  perform private.insert_entry(
    context, entry, number, 'reversal', reversed_on, reversed_on, private.read_label(request -> 'reason'), null,
    original.id, null, built);
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Agrega una versión de la clasificación. Nunca lee ni escribe partidas para modificarlas. */
create function private.classify_entry(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  original public.journal_entries;
  movement record;
  splits jsonb := request -> 'splits';
  classification uuid := gen_random_uuid();
  summary record;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'entryId', 'splits');
  context := private.begin_command(request -> 'idempotency', 'classify_entry', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  perform private.read_array(splits, 0, 50);
  perform private.require_keys(item, 'categoryId', 'amount') from jsonb_array_elements(splits) item;

  select * into original from public.journal_entries candidate
  where candidate.id = private.read_uuid(request -> 'entryId') and candidate.owner_id = context.owner_id;
  if not found then
    perform private.fail('not_found', 'entry');
  elsif original.kind not in ('expense', 'income', 'refund') then
    perform private.fail('invalid_input', 'kind');
  end if;

  response := private.record_command(context, original.id, jsonb_build_object('entryId', original.id));
  insert into public.classifications (id, owner_id, entry_id, version, command_id)
  select classification, context.owner_id, original.id, coalesce(max(previous.version), 0) + 1, context.command_id
  from public.classifications previous where previous.entry_id = original.id;

  if jsonb_array_length(splits) > 0 then
    select * into movement from private.movement_of(original.id);
    select count(distinct private.read_uuid(item -> 'categoryId')) as categories,
      bool_and(money.unit = movement.unit) as same_unit, min(money.minor) as smallest, sum(money.minor) as total,
      count(category.id) as owned
    into summary
    from jsonb_array_elements(splits) item
    cross join lateral private.read_money(item -> 'amount') money
    left join public.categories category
      on category.id = private.read_uuid(item -> 'categoryId') and category.owner_id = context.owner_id;
    if summary.smallest <= 0 or summary.categories <> jsonb_array_length(splits) then
      perform private.fail('invalid_input', 'splits');
    elsif not summary.same_unit then
      perform private.fail('unit_mismatch', 'splits');
    elsif summary.total <> movement.amount then
      perform private.fail('split_mismatch');
    elsif summary.owned <> jsonb_array_length(splits) then
      perform private.fail('not_found', 'category');
    end if;
    insert into public.classification_splits (classification_id, category_id, owner_id, unit, amount)
    select classification, private.read_uuid(item -> 'categoryId'), context.owner_id, money.unit, money.minor
    from jsonb_array_elements(splits) item cross join lateral private.read_money(item -> 'amount') money;
  end if;
  return response;
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/*
 * Asiento ya registrado con esa clave y ese contenido, o `null`. Toma el mismo bloqueo que los comandos: si el original
 * todavía se está escribiendo, espera su resultado.
 */
create function private.recorded_entry(request jsonb) returns jsonb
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
  elsif recorded.content_hash <> context.content_hash then
    perform private.fail('idempotency_conflict');
  end if;
  return recorded.response || '{"outcome": "replayed"}';
end
$$;

/*
 * Guarda una operación que no se puede confirmar por falta de evidencia. No escribe asientos. Una clave que ya está en
 * el ledger no vuelve a revisión.
 */
create function private.enqueue_review(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  input jsonb := request -> 'operation';
  operation private.operation;
  previous public.reviews;
  recorded private.commands;
  review uuid := gen_random_uuid();
begin
  perform private.require_keys(request, 'operation', 'reason');
  context := private.open_command(input -> 'idempotency', 'enqueue_review', input - 'idempotency');
  select * into previous from public.reviews queued
  where queued.owner_id = context.owner_id and queued.source = context.source
    and queued.connection_id is not distinct from context.connection_id and queued.reference = context.reference;
  recorded := private.recorded_command(context);
  if recorded.id is not null or previous.content_hash <> context.content_hash then
    perform private.fail('idempotency_conflict');
  elsif previous.id is not null then
    return jsonb_build_object('outcome', 'replayed', 'reviewId', previous.id);
  end if;
  perform private.check_connection(context);

  operation := private.read_operation(
    input - array['idempotency', 'occurredOn', 'postedOn', 'description']);
  perform private.read_date(input -> 'occurredOn'), private.read_date(input -> 'postedOn'),
    private.read_label(input -> 'description');
  if (
    select count(*) from public.accounts account
    where account.owner_id = context.owner_id and account.product_kind is not null
      and account.id in (operation.account_id, operation.to_account_id)
  ) <> num_nonnulls(operation.account_id, operation.to_account_id) or (
    operation.related_entry_id is not null and not exists (
      select from public.journal_entries entry
      where entry.id = operation.related_entry_id and entry.owner_id = context.owner_id
    )
  ) then
    perform private.fail('not_found');
  end if;

  insert into public.reviews (id, owner_id, source, connection_id, reference, operation, reason, content_hash)
  values (
    review, context.owner_id, context.source, context.connection_id, context.reference, input,
    private.read_label(request -> 'reason'), context.content_hash
  );
  insert into public.audit_events (owner_id, actor, action, entity_id)
  values (context.owner_id, 'session:' || (select auth.uid()), context.name, review);
  return jsonb_build_object('outcome', 'created', 'reviewId', review);
exception
  when unique_violation then raise;
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* -------------------------------------------------- Permisos */

-- Las funciones auxiliares solo las ejecuta el rol de los comandos, salvo las de administración de identidades.
do $$
declare
  helper regprocedure;
begin
  for helper in
    select oid from pg_catalog.pg_proc
    where pronamespace = 'private'::regnamespace and prorettype <> 'trigger'::regtype and not prosecdef
      and proname not in ('provision_owner', 'relink_owner')
  loop
    execute format('grant execute on function %s to saldo_ledger', helper);
  end loop;
end
$$;

-- Los comandos corren como `saldo_ledger` y solo los invoca un usuario con sesión. Viven en `private`; la Data API llega
-- a ellos por envoltorios `security invoker`, así que ninguna función publicada eleva privilegios por sí misma.
grant create on schema private to saldo_ledger;
do $$
declare
  command text;
begin
  foreach command in array array[
    'post_journal_entry', 'open_account', 'reverse_journal_entry', 'classify_entry', 'enqueue_review',
    'recorded_entry'
  ] loop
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
