-- Resolución de la cola de revisión y categorías.

/* Como el comienzo de un comando sin clave de idempotencia: propietario de la sesión y comandos en serie. */
create function private.lock_owner() returns uuid
language plpgsql set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
begin
  if owner is null then
    perform private.fail('unauthenticated');
  elsif current_setting('transaction_isolation') <> 'read committed' then
    perform private.fail('unavailable', 'isolation');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text, 0));
  return owner;
end
$$;

/* -------------------------------------------------- Revisiones */

create index reviews_timeline on public.reviews (owner_id, recorded_at desc, id desc);

-- Solo se guardan los descartes. Una revisión está confirmada si su operación se registró con la misma clave.
alter table public.reviews add unique (id, owner_id);
create table public.review_dismissals (
  review_id   uuid primary key,
  owner_id    uuid not null references public.owners,
  note        private.label,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (review_id, owner_id) references public.reviews (id, owner_id)
);
create index review_dismissals_owner on public.review_dismissals (owner_id);

create trigger append_only before update or delete or truncate on public.review_dismissals
  for each statement execute function private.reject_change();
alter table public.review_dismissals enable row level security;
revoke all on public.review_dismissals from public, anon, authenticated, service_role;
create policy owner_select on public.review_dismissals for select to authenticated, saldo_ledger
  using (owner_id = (select private.current_owner()));
create policy ledger_insert on public.review_dismissals for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()));
grant select on public.review_dismissals to authenticated, saldo_ledger;
grant insert on public.review_dismissals to saldo_ledger;

/*
 * Estado de cada revisión del propietario de la sesión. Es `security definer` porque las claves de los comandos no son
 * legibles para la app; solo entrega el identificador y el estado.
 */
create function private.review_states() returns table (review_id uuid, status text)
language sql stable security definer set search_path = ''
as $$
  select review.id, case
    when done.id is not null then 'confirmed' when dismissal.review_id is not null then 'dismissed' else 'pending' end
  from public.reviews review
  left join public.review_dismissals dismissal on dismissal.review_id = review.id
  left join private.commands done on done.owner_id = review.owner_id and done.source = review.source
    and done.reference = review.reference and done.connection_id is not distinct from review.connection_id
    and done.name = 'post_journal_entry'
  where review.owner_id = (select private.current_owner())
$$;

/* Confirma o descarta. Confirmar es `post_journal_entry` con la clave original, en la misma transacción. */
create function private.resolve_review(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  action text := private.read_text(request -> 'action', '^(dismiss|confirm)$');
  note private.label;
  owner uuid;
  review public.reviews;
  state text;
  posted jsonb;
begin
  perform private.require_keys(
    request, 'action', 'reviewId', case action when 'dismiss' then 'note' else 'entry' end);
  owner := private.lock_owner();
  select * into review from public.reviews queued
  where queued.id = private.read_uuid(request -> 'reviewId') and queued.owner_id = owner;
  if not found then
    perform private.fail('not_found', 'review');
  end if;
  select states.status into strict state from private.review_states() states where states.review_id = review.id;

  if action = 'dismiss' then
    if request -> 'note' <> 'null' then
      note := private.read_label(request -> 'note');
    end if;
    if state = 'confirmed' then
      perform private.fail('already_resolved');
    elsif state = 'dismissed' then
      return jsonb_build_object('outcome', 'replayed', 'reviewId', review.id, 'entryId', null);
    end if;
    insert into public.review_dismissals (review_id, owner_id, note) values (review.id, owner, note);
    posted := '{"outcome": "created", "entryId": null}';
  else
    if request #> '{entry,idempotency}' is distinct from review.operation -> 'idempotency' then
      perform private.fail('invalid_input', 'idempotency');
    elsif state = 'dismissed' then
      perform private.fail('already_resolved');
    end if;
    posted := private.post_journal_entry(request -> 'entry');
  end if;
  if posted ->> 'outcome' = 'created' then
    insert into public.audit_events (owner_id, actor, action, entity_id, detail)
    values (owner, 'session:' || (select auth.uid()), 'resolve_review', review.id, jsonb_build_object('action', action));
  end if;
  return posted || jsonb_build_object('reviewId', review.id);
exception
  when unique_violation then raise;
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.review_json(review public.reviews, status text) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', review.id, 'operation', review.operation, 'reason', review.reason, 'status', status,
    'accountName', (
      select account.name from public.accounts account
      where account.id = coalesce(review.operation ->> 'accountId', review.operation ->> 'fromAccountId')::uuid),
    'counterAccountName', (
      select account.name from public.accounts account where account.id = (review.operation ->> 'toAccountId')::uuid),
    'recordedAt', to_char(review.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )
$$;

create function public.get_review(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  result jsonb;
begin
  perform private.require_owner();
  select private.review_json(review, states.status) into result
  from public.reviews review join private.review_states() states on states.review_id = review.id
  where review.id = (request ->> 'reviewId')::uuid;
  if result is null then
    perform private.fail('not_found');
  end if;
  return result;
end
$$;

/*
 * Pendientes, de la más reciente a la más antigua. El cursor es el identificador de la última entregada: su posición no
 * cambia aunque se resuelva entre una página y otra.
 */
create function public.list_reviews(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  size integer := (request ->> 'limit')::integer;
  anchor uuid := (request ->> 'cursor')::uuid;
  anchored_at timestamptz;
  items jsonb;
begin
  perform private.require_owner();
  if anchor is not null then
    select review.recorded_at into anchored_at from public.reviews review where review.id = anchor;
  end if;
  if size is null or size not between 1 and 100 or (anchor is not null and anchored_at is null) then
    perform private.fail('invalid_input');
  end if;
  select jsonb_agg(private.review_json(page.review, 'pending')
    order by (page.review).recorded_at desc, (page.review).id desc) into items
  from (
    select review from public.reviews review join private.review_states() states on states.review_id = review.id
    where states.status = 'pending' and (anchor is null or (review.recorded_at, review.id) < (anchored_at, anchor))
    order by review.recorded_at desc, review.id desc
    limit size + 1
  ) page;
  -- Se pide una fila de más para saber si queda otra página.
  if jsonb_array_length(items) > size then
    items := items - size;
    return jsonb_build_object('items', items, 'nextCursor', items -> (size - 1) -> 'id');
  end if;
  return jsonb_build_object('items', coalesce(items, '[]'), 'nextCursor', null);
end
$$;

/* -------------------------------------------------- Categorías */

-- Se escriben solo por sus RPC. Con escritura directa, dos solicitudes simultáneas podrían dejar una subcategoría activa
-- bajo una raíz archivada, o un tercer nivel.
drop policy owner_insert on public.categories;
drop policy owner_update on public.categories;
revoke insert (name, parent_id), update (name, archived_at) on public.categories from authenticated;
create policy ledger_insert on public.categories for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()));
create policy ledger_update on public.categories for update to saldo_ledger
  using (owner_id = (select private.current_owner()))
  with check (owner_id = (select private.current_owner()));
grant insert (owner_id, parent_id, name), update (name, archived_at) on public.categories to saldo_ledger;

create function private.category_json(category public.categories) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('id', category.id, 'parentId', category.parent_id, 'name', category.name,
    'archived', category.archived_at is not null)
$$;

/* Repetir un cambio sin efecto no deja auditoría. */
create function private.audit_category(category public.categories, action text) returns void
language sql set search_path = ''
as $$
  insert into public.audit_events (owner_id, actor, action, entity_id, detail)
  values (category.owner_id, 'session:' || (select auth.uid()), action, category.id, private.category_json(category))
$$;

create function private.create_category(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
  parent uuid;
  category public.categories;
begin
  perform private.require_keys(request, 'parentId', 'name');
  owner := private.lock_owner();
  if request -> 'parentId' <> 'null' then
    parent := private.read_uuid(request -> 'parentId');
    if not exists (
      select from public.categories root
      where root.id = parent and root.owner_id = owner and root.parent_id is null and root.archived_at is null
    ) then
      perform private.fail('invalid_input', 'parent');
    end if;
  end if;
  insert into public.categories (owner_id, parent_id, name)
  values (owner, parent, private.read_label(request -> 'name')) returning * into category;
  perform private.audit_category(category, 'create_category');
  return private.category_json(category);
exception
  when unique_violation then perform private.fail('duplicated_name');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.rename_category(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
  new_name private.label;
  category public.categories;
begin
  perform private.require_keys(request, 'categoryId', 'name');
  new_name := private.read_label(request -> 'name');
  owner := private.lock_owner();
  select * into category from public.categories owned
  where owned.id = private.read_uuid(request -> 'categoryId') and owned.owner_id = owner;
  if not found then
    perform private.fail('not_found', 'category');
  elsif category.name <> new_name then
    update public.categories set name = new_name where id = category.id returning * into category;
    perform private.audit_category(category, 'rename_category');
  end if;
  return private.category_json(category);
exception
  when unique_violation then perform private.fail('duplicated_name');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function private.archive_category(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
  archiving boolean;
  category public.categories;
begin
  perform private.require_keys(request, 'categoryId', 'archived');
  if jsonb_typeof(request -> 'archived') <> 'boolean' then
    perform private.fail('invalid_input', 'archived');
  end if;
  archiving := (request -> 'archived')::boolean;
  owner := private.lock_owner();
  select * into category from public.categories owned
  where owned.id = private.read_uuid(request -> 'categoryId') and owned.owner_id = owner;
  if not found then
    perform private.fail('not_found', 'category');
  elsif (category.archived_at is not null) <> archiving then
    if archiving and exists (
      select from public.categories child where child.parent_id = category.id and child.archived_at is null
    ) then
      perform private.fail('invalid_input', 'active_children');
    elsif not archiving and exists (
      select from public.categories root where root.id = category.parent_id and root.archived_at is not null
    ) then
      perform private.fail('invalid_input', 'archived_parent');
    end if;
    update public.categories set archived_at = case when archiving then now() end where id = category.id
    returning * into category;
    perform private.audit_category(category, 'archive_category');
  end if;
  return private.category_json(category);
exception
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

create function public.list_categories(request jsonb default '{}') returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  perform private.require_owner();
  return (
    select coalesce(jsonb_agg(private.category_json(category) order by lower(category.name), category.id), '[]')
    from public.categories category
  );
end
$$;

/* -------------------------------------------------- Permisos */

grant execute on function
  private.lock_owner(), private.category_json(public.categories), private.audit_category(public.categories, text)
to saldo_ledger;
grant execute on function
  private.review_states(), private.review_json(public.reviews, text), private.category_json(public.categories),
  public.get_review(jsonb), public.list_reviews(jsonb), public.list_categories(jsonb)
to authenticated;

grant create on schema private to saldo_ledger;
alter function private.review_states() owner to saldo_ledger;
do $$
declare
  command text;
begin
  foreach command in array array['resolve_review', 'create_category', 'rename_category', 'archive_category'] loop
    execute format('grant execute on function private.%I(jsonb) to authenticated', command);
    execute format('alter function private.%I(jsonb) owner to saldo_ledger', command);
    execute format(
      'create function public.%1$I(request jsonb) returns jsonb language sql set search_path = ''''
         as $body$ select private.%1$I(request) $body$', command);
    execute format('grant execute on function public.%I(jsonb) to authenticated', command);
  end loop;
end
$$;

-- `classify_entry` pertenece a `saldo_ledger`: solo ese rol puede reemplazarla.
set role saldo_ledger;

/*
 * Agrega una versión de la clasificación. Nunca lee ni escribe partidas para modificarlas. Una categoría archivada solo se
 * admite si el asiento ya la tenía: corregir otra división no obliga a quitarla.
 */
create or replace function private.classify_entry(request jsonb) returns jsonb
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
    elsif exists (
      select from jsonb_array_elements(splits) item
      join public.categories category on category.id = private.read_uuid(item -> 'categoryId')
      where category.archived_at is not null and category.id not in (
        select kept.category_id from public.classification_splits kept where kept.classification_id = (
          select previous.id from public.classifications previous
          where previous.entry_id = original.id and previous.id <> classification
          order by previous.version desc limit 1
        )
      )
    ) then
      perform private.fail('invalid_input', 'archived_category');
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

reset role;
revoke create on schema private from saldo_ledger;
