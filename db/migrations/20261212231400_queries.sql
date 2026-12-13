-- Lecturas. Son `security invoker`: cada tabla aplica la RLS de quien consulta. Los importes salen como texto, porque
-- un cliente JavaScript perdería precisión con números.

/* Una sesión sin propietario es un error: una lista vacía se leería como «no tienes datos». */
create function private.require_owner() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if private.current_owner() is null then
    raise exception using errcode = 'P0001', message = 'unauthenticated';
  end if;
end
$$;

create function private.entry_json(entry uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id, 'kind', e.kind, 'occurredOn', e.occurred_on, 'postedOn', e.posted_on,
    'description', e.description, 'bookUnit', e.book_unit, 'relatedEntryId', e.related_entry_id,
    'reverses', e.reverses_id, 'unmeasuredFx', e.unmeasured_fx, 'unmeasuredUf', e.unmeasured_uf,
    'reversedBy', (select reversal.id from public.journal_entries reversal where reversal.reverses_id = e.id),
    'recordedAt', to_char(e.recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'postings', (
      select jsonb_agg(jsonb_build_object(
        'account', case when a.system_role is null
          then jsonb_build_object('kind', 'account', 'id', a.id)
          else jsonb_build_object('kind', 'system', 'role', a.system_role) end,
        'amount', private.money_json(p.unit, p.amount),
        'bookAmount', private.money_json(e.book_unit, p.book_amount),
        'fx', private.quote_json(row(
          p.unit, e.book_unit, p.fx_rate, p.fx_date, p.fx_source, p.fx_reference, p.fx_provider)::private.quote)
      ) || case when p.valuation is null then '{}' else jsonb_build_object('valuation', p.valuation) end
        order by p.position)
      from public.postings p join public.accounts a on a.id = p.account_id
      where p.entry_id = e.id
    )
  ) || case when e.intent is null then '{}' else jsonb_build_object('intent', e.intent) end
  from public.journal_entries e where e.id = entry
$$;

create function public.get_entry(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  result jsonb;
begin
  perform private.require_owner();
  result := private.entry_json((request ->> 'entryId')::uuid);
  if result is null then
    raise exception using errcode = 'P0001', message = 'not_found';
  end if;
  return result;
end
$$;

/* Cotización usada. Es de referencia si se publicó para una fecha anterior a la del hecho. */
create function private.applied_quote(value private.quote, applied_on date) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('quote', private.quote_json(value), 'role',
    case when value.source = 'official' and value.quoted_on < applied_on then 'reference' else 'current' end)
$$;

/* Cuentas valorizadas a una fecha. Sin una publicación aplicable el valor es desconocido; nunca se informa el costo. */
create function private.accounts_on(today date) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'name', a.name, 'institution', a.institution, 'productKind', a.product_kind, 'unit', a.unit,
    'status', case when a.closed_on is null then 'open' else 'closed' end,
    'lastPostedOn', activity.last_posted_on,
    'balance', case when known.opening
      then jsonb_build_object('state', 'known', 'value', private.money_json(a.unit, natural_side.quantity))
      else unknown_opening end,
    'baseBalance', case
      when not known.opening then unknown_opening
      when a.unit = o.base_unit then
        jsonb_build_object('state', 'known', 'value', private.money_json(a.unit, natural_side.quantity))
      when published.id is null then '{"state": "unknown", "reasons": ["fx_missing"]}'
      else case when published.published_for < today
        then '{"state": "estimated", "reasons": ["reference_quote"]}'::jsonb else '{"state": "known"}' end
        || jsonb_build_object('value', private.money_json(o.base_unit, private.convert_amount(
          natural_side.quantity, published.rate, a.unit, o.base_unit)))
    end,
    'baseQuote', case when known.opening and published.id is not null then private.applied_quote(row(
      published.base, published.quote, published.rate, published.published_for, 'official', published.reference,
      published.provider)::private.quote, today) end
  ) order by a.created_at, a.id), '[]')
  from public.accounts a
  join public.owners o on o.id = a.owner_id
  cross join (select '{"state": "unknown", "reasons": ["opening_unknown"]}'::jsonb as unknown_opening) constants
  cross join lateral (select private.opening_known(a.id) as opening) known
  cross join lateral private.position_of(a.id) position
  cross join lateral (
    select case a.class when 'liability' then -position.quantity else position.quantity end as quantity
  ) natural_side
  cross join lateral (
    select max(e.posted_on) as last_posted_on
    from public.postings p join public.journal_entries e on e.id = p.entry_id where p.account_id = a.id
  ) activity
  left join lateral (
    select * from private.applicable_quotes(today, o.base_unit) official where official.base = a.unit
  ) published on true
  where a.product_kind is not null
$$;

create function public.list_accounts(request jsonb default '{}') returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  perform private.require_owner();
  return private.accounts_on((now() at time zone 'America/Santiago')::date);
end
$$;

/* Todo lo que el dominio necesita para construir una operación, en una sola instantánea. */
create function public.operation_basis(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  -- Sin repetidas: que una transferencia use dos veces la misma cuenta lo rechaza el motor, no esta lectura.
  ids uuid[] := array(
    select listed.id::uuid from jsonb_array_elements_text(request -> 'accountIds') with ordinality listed (id, place)
    group by listed.id order by min(listed.place)
  );
  related uuid := (request ->> 'relatedEntryId')::uuid;
  quotes_on date := (request ->> 'quotesOn')::date;
  owner_unit text;
  accounts jsonb;
  refund jsonb;
  official jsonb;
begin
  perform private.require_owner();
  select owner.base_unit into owner_unit from public.owners owner;
  select jsonb_agg(jsonb_build_object(
    'accountId', a.id, 'productKind', a.product_kind, 'unit', a.unit,
    'status', case when a.closed_on is null then 'open' else 'closed' end,
    'version', position.version, 'openingKnown', private.opening_known(a.id),
    'quantity', private.money_json(a.unit, position.quantity), 'cost', private.money_json(owner_unit, position.cost)
  ) order by array_position(ids, a.id)) into accounts
  from public.accounts a cross join lateral private.position_of(a.id) position
  where a.id = any (ids) and a.product_kind is not null;

  if related is not null then
    select jsonb_build_object('entry', private.entry_json(e.id), 'refunded', private.refunded_json(e.id, owner_unit))
    into refund from public.journal_entries e where e.id = related;
  end if;
  select coalesce(jsonb_agg(private.quote_json(row(
    q.base, q.quote, q.rate, q.published_for, 'official', q.reference, q.provider)::private.quote) order by q.base), '[]')
  into official from private.applicable_quotes(quotes_on, owner_unit) q;
  if coalesce(jsonb_array_length(accounts), 0) <> cardinality(ids) or (related is not null and refund is null) then
    raise exception using errcode = 'P0001', message = 'not_found';
  end if;
  return jsonb_build_object(
    'bookUnit', owner_unit, 'accounts', accounts, 'refundOf', refund, 'officialQuotes', official);
end
$$;

/*
 * Un movimiento por cada cuenta de producto que toca el asiento, del más reciente al más antiguo. El cursor es el
 * identificador del último movimiento entregado; los asientos no cambian, así que su posición es estable.
 */
create function public.list_movements(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  account uuid := (request ->> 'accountId')::uuid;
  status text := request ->> 'status';
  first_day date := (request ->> 'from')::date;
  last_day date := (request ->> 'to')::date;
  -- `%`, `_` y `\` se buscan como texto.
  pattern text := '%' || regexp_replace(nullif(request ->> 'search', ''), '([\\%_])', '\\\1', 'g') || '%';
  size integer := (request ->> 'limit')::integer;
  anchor record;
  items jsonb;
begin
  perform private.require_owner();
  if size is null or size not between 1 and 100 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if request ->> 'cursor' is not null then
    select e.occurred_on, e.recorded_at, e.id, p.position into anchor
    from public.postings p join public.journal_entries e on e.id = p.entry_id
    where p.id = (request ->> 'cursor')::uuid;
    if not found then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
  else
    select null::date as occurred_on, null::timestamptz as recorded_at, null::uuid as id, null::smallint as position
    into anchor;
  end if;

  select jsonb_agg(row_json order by ordinal) into items from (
    select row_number() over (order by e.occurred_on desc, e.recorded_at desc, e.id desc, p.position) as ordinal,
      jsonb_build_object(
        'id', p.id, 'entryId', e.id, 'kind', e.kind,
        'status', case when reversal.id is null then 'confirmed' else 'reversed' end,
        'occurredOn', e.occurred_on, 'postedOn', e.posted_on, 'description', e.description,
        'accountId', a.id, 'accountName', a.name, 'counterAccountName', counterpart.name,
        'category', classification.names, 'amount', private.money_json(p.unit, total.amount),
        'quotes', used.quotes
      ) as row_json
    from public.journal_entries e
    join public.postings p on p.entry_id = e.id
    join public.accounts a on a.id = p.account_id and a.product_kind is not null
    left join public.journal_entries reversal on reversal.reverses_id = e.id
    -- Una reversión conserva las cotizaciones del original y se juzgan con la fecha de ese hecho.
    left join public.journal_entries original on original.id = e.reverses_id
    cross join lateral (
      select coalesce(jsonb_agg(private.applied_quote(
        single.quote, coalesce(original.occurred_on, e.occurred_on)) order by single.place), '[]') as quotes
      from (
        select min(q.position) as place, row(
          q.unit, e.book_unit, q.fx_rate, q.fx_date, q.fx_source, q.fx_reference, q.fx_provider)::private.quote as quote
        from public.postings q where q.entry_id = e.id and q.fx_rate is not null
        group by q.unit, q.fx_rate, q.fx_date, q.fx_source, q.fx_reference, q.fx_provider
      ) single
    ) used
    cross join lateral (
      select sum(same.amount) as amount, min(same.position) as first_position
      from public.postings same where same.entry_id = e.id and same.account_id = p.account_id
    ) total
    left join lateral (
      select other.name from public.postings q join public.accounts other on other.id = q.account_id
      where q.entry_id = e.id and other.id <> a.id and other.product_kind is not null
      order by q.position limit 1
    ) counterpart on true
    left join lateral (
      select left(string_agg(c.name, ', ' order by s.amount desc, c.name), 120) as names
      from public.classification_splits s join public.categories c on c.id = s.category_id
      where s.classification_id = (
        select latest.id from public.classifications latest
        where latest.entry_id = e.id order by latest.version desc limit 1
      )
    ) classification on true
    where p.position = total.first_position
      and (account is null or a.id = account)
      and (first_day is null or e.occurred_on >= first_day)
      and (last_day is null or e.occurred_on <= last_day)
      and (pattern is null or e.description ilike pattern)
      and (status is null or status = case when reversal.id is null then 'confirmed' else 'reversed' end)
      and (anchor.id is null
        or (e.occurred_on, e.recorded_at, e.id) < (anchor.occurred_on, anchor.recorded_at, anchor.id)
        or (e.id = anchor.id and p.position > anchor.position))
    order by e.occurred_on desc, e.recorded_at desc, e.id desc, p.position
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

grant execute on function
  private.fail(text, text), private.in_range(numeric), private.money_json(text, numeric),
  private.quote_json(private.quote), private.require_owner(), private.entry_json(uuid),
  private.opening_known(uuid, integer), private.position_of(uuid, integer), private.movement_of(uuid),
  private.refunded_of(uuid, integer), private.refunded_json(uuid, text),
  private.convert_amount(numeric, numeric, text, text), private.applicable_quotes(date, text),
  private.applied_quote(private.quote, date), private.accounts_on(date),
  public.get_entry(jsonb), public.list_accounts(jsonb), public.operation_basis(jsonb), public.list_movements(jsonb)
to authenticated;
