-- Lecturas de lo importado, y de dónde salió cada movimiento.

create function private.import_record_json(
  record public.import_records, batch public.import_batches, account uuid, state text, entry uuid, review uuid
) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'id', record.id, 'batchId', record.batch_id, 'institutionId', batch.institution_id, 'sourceId', batch.source_id,
    'account', jsonb_build_object('ref', record.ref, 'unit', record.unit, 'products', record.products),
    'accountId', account, 'content', record.content, 'state', state, 'entryId', entry, 'reviewId', review)
$$;

create function public.get_import_record(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  result jsonb;
begin
  perform private.require_owner();
  select jsonb_build_object(
    'record', private.import_record_json(
      record, batch, states.account_id, states.state, states.entry_id, states.review_id),
    'connection', jsonb_build_object('id', batch.connection_id, 'channel', batch.source), 'attempt', states.attempt
  ) into result
  from public.import_records record
  join public.import_batches batch on batch.id = record.batch_id
  cross join lateral private.import_states(array[record.id]) states
  where record.id = (request ->> 'recordId')::uuid;
  if result is null then
    perform private.fail('not_found');
  end if;
  return result;
end
$$;

/* Cuotas del plan vigente de cada compra. Una sola cuota es no tener plan. */
create function private.current_plans() returns table (entry_id uuid, count smallint)
language sql stable set search_path = ''
as $$
  select latest.entry_id, latest.count from (
    select distinct on (plan.entry_id) plan.entry_id, plan.count from public.installment_plans plan
    order by plan.entry_id, plan.version desc
  ) latest
  where latest.count > 1
$$;

/* Todo lo que necesita la revisión, en una sola instantánea. */
create function public.import_basis(request jsonb default '{}') returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
  result jsonb;
begin
  perform private.require_owner();
  with records as materialized (
    select record, states.account_id, states.state, states.entry_id, states.review_id
    from private.import_states() states join public.import_records record on record.id = states.record_id
  ), pending as materialized (
    select records.*, batch from records join public.import_batches batch on batch.id = (records.record).batch_id
    where records.state = 'pending' order by batch.number, (records.record).position limit 500
  ), movements as (
    select pending.account_id, ((pending.record).content #>> '{movement,occurredOn}')::date as occurred_on,
      ((pending.record).content #>> '{movement,postedOn}')::date as posted_on
    from pending where (pending.record).content ->> 'type' = 'movement'
  ), span as (
    select min(movements.occurred_on) - 10 as first_day, max(movements.posted_on) + 10 as last_day from movements
  ), touched as (
    select distinct entry.id from public.journal_entries entry
    join public.postings posting on posting.entry_id = entry.id
    cross join span
    where posting.account_id in (select movements.account_id from movements)
      and entry.kind not in ('opening', 'reversal')
      and ((entry.posted_on >= span.first_day and entry.occurred_on <= span.last_day)
        or entry.id in (select plan.entry_id from private.current_plans() plan))
      and not exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id)
  ), backing as (
    select records.entry_id, jsonb_agg(jsonb_build_object(
      'batchId', batch.id, 'sourceId', batch.source_id, 'accountId', records.account_id
    ) order by (records.record).id) as evidence
    from records join public.import_batches batch on batch.id = (records.record).batch_id
    where records.entry_id is not null group by records.entry_id
  ), counted as (
    select (records.record).batch_id, jsonb_build_object(
      'pending', count(*) filter (where records.state = 'pending'),
      'confirmed', count(*) filter (where records.state = 'confirmed'),
      'linked', count(*) filter (where records.state = 'linked'),
      'dismissed', count(*) filter (where records.state = 'dismissed')) as totals
    from records group by (records.record).batch_id
  )
  select jsonb_build_object(
    'today', (now() at time zone 'America/Santiago')::date,
    'connections', (
      select coalesce(jsonb_agg(private.connection_json(connection) order by connection.created_at, connection.id), '[]')
      from public.connections connection
      where connection.provider is not null and connection.revoked_at is null),
    'batches', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', batch.id, 'connectionId', batch.connection_id, 'institutionId', batch.institution_id,
        'sourceId', batch.source_id, 'name', batch.name, 'receivedAt', private.instant(batch.recorded_at),
        'notices', batch.notices,
        'records', coalesce(counted.totals, '{"pending": 0, "confirmed": 0, "linked": 0, "dismissed": 0}')
      ) order by batch.number desc), '[]')
      from (select * from public.import_batches received order by received.number desc limit 50) batch
      left join counted on counted.batch_id = batch.id),
    'pending', (
      select coalesce(jsonb_agg(private.import_record_json(
        pending.record, pending.batch, pending.account_id, pending.state, pending.entry_id, pending.review_id)
        order by (pending.batch).number, (pending.record).position), '[]') from pending),
    'pendingCount', (select count(*) from records where records.state = 'pending'),
    'entries', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'entryId', entry.id, 'kind', entry.kind, 'occurredOn', entry.occurred_on, 'postedOn', entry.posted_on,
        'description', entry.description, 'installments', plan.count,
        'legs', (
          select jsonb_agg(jsonb_build_object('accountId', leg.account_id, 'amount', private.money_json(leg.unit, leg.amount))
            order by leg.place)
          from (
            select posting.account_id, posting.unit, sum(posting.amount) as amount, min(posting.position) as place
            from public.postings posting join public.accounts account on account.id = posting.account_id
            where posting.entry_id = entry.id and account.product_kind is not null
            group by posting.account_id, posting.unit
          ) leg),
        'evidence', coalesce(backing.evidence, '[]')
      ) order by entry.occurred_on, entry.number), '[]')
      from touched join public.journal_entries entry on entry.id = touched.id
      left join private.current_plans() plan on plan.entry_id = entry.id
      left join backing on backing.entry_id = entry.id),
    'accounts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'accountId', account.id, 'productKind', account.product_kind, 'unit', account.unit, 'openedOn', account.opened_on,
        'status', case when account.closed_on is null then 'open' else 'closed' end
      ) order by account.created_at, account.id), '[]')
      from public.accounts account where account.product_kind is not null),
    'links', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'institutionId', link.institution_id, 'ref', link.ref, 'unit', link.unit, 'accountId', link.account_id
      ) order by link.institution_id, link.ref, link.unit), '[]')
      from private.current_links(owner) link),
    'rules', private.current_rules(owner)
  ) into result;
  return result;
end
$$;

/* -------------------------------------------------- Origen de un movimiento */

/* Se vinculó con un documento, nació de uno o lo escribió la persona. */
create function private.entry_origins(entries uuid[]) returns table (entry_id uuid, origin text)
language sql stable set search_path = ''
as $$
  select entry, case
    when bool_or(backed.state = 'linked') then 'reconciled' when bool_or(backed.born) then 'imported' else 'manual' end
  from unnest(entries) entry left join private.entry_records(entries) backed on backed.entry_id = entry
  group by entry
$$;

alter function public.list_movements(jsonb) rename to movement_page;
alter function public.movement_page(jsonb) set schema private;

/* Un movimiento por cada cuenta de producto que toca el asiento, con su origen. */
create function public.list_movements(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  page jsonb := private.movement_page(request);
begin
  return page || jsonb_build_object('items', (
    with origins as materialized (
      select * from private.entry_origins(array(
        select distinct (item ->> 'entryId')::uuid from jsonb_array_elements(page -> 'items') item))
    )
    select coalesce(jsonb_agg(listed.item || jsonb_build_object('origin', origins.origin) order by listed.place), '[]')
    from jsonb_array_elements(page -> 'items') with ordinality listed (item, place)
    join origins on origins.entry_id = (listed.item ->> 'entryId')::uuid
  ));
end
$$;

alter function public.get_entry_detail(jsonb) rename to entry_detail;
alter function public.entry_detail(jsonb) set schema private;

/* Un asiento con su clasificación, lo devuelto y los documentos que lo respaldan. */
create function public.get_entry_detail(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  detail jsonb := private.entry_detail(request);
begin
  return detail || jsonb_build_object('evidence', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'recordId', record.id, 'institutionId', batch.institution_id, 'sourceId', batch.source_id,
      'documentName', batch.name, 'receivedAt', private.instant(batch.recorded_at), 'state', backed.state
    ) order by backed.state, batch.number, record.position), '[]')
    from private.entry_records(array[(request ->> 'entryId')::uuid]) backed
    join public.import_records record on record.id = backed.record_id
    join public.import_batches batch on batch.id = record.batch_id
    where backed.state is not null));
end
$$;

/* -------------------------------------------------- Permisos */

grant execute on function
  private.import_record_json(public.import_records, public.import_batches, uuid, text, uuid, uuid),
  private.current_plans(), private.entry_origins(uuid[]),
  public.get_import_record(jsonb), public.import_basis(jsonb), public.list_movements(jsonb), public.get_entry_detail(jsonb)
to authenticated;
