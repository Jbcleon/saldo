-- Lecturas de detalle y base del resumen. Como las anteriores, son `security invoker`.

/* Cuenta con los datos de su detalle. El resumen es el mismo que entrega `list_accounts`. */
create function public.get_account(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  result jsonb;
begin
  perform private.require_owner();
  select jsonb_build_object(
    'account', summary, 'openedOn', account.opened_on, 'closedOn', account.closed_on,
    'openingKnown', private.opening_known(account.id)
  ) into result
  from public.accounts account
  join lateral jsonb_array_elements(
    private.accounts_on((now() at time zone 'America/Santiago')::date)) summary on summary ->> 'id' = account.id::text
  where account.id = (request ->> 'accountId')::uuid and account.product_kind is not null;
  if result is null then
    perform private.fail('not_found');
  end if;
  return result;
end
$$;

/* Un asiento con su clasificación vigente y, si es un gasto, lo que ya se devolvió. */
create function public.get_entry_detail(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  result jsonb;
begin
  perform private.require_owner();
  select jsonb_build_object(
    'entry', private.entry_json(entry.id),
    'splits', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'categoryId', part.category_id, 'amount', private.money_json(part.unit, part.amount)
      ) order by part.amount desc, part.category_id), '[]')
      from public.classification_splits part where part.classification_id = (
        select latest.id from public.classifications latest
        where latest.entry_id = entry.id order by latest.version desc limit 1
      )
    ),
    'refunded', case when entry.kind = 'expense' then private.refunded_json(entry.id, entry.book_unit) end
  ) into result
  from public.journal_entries entry where entry.id = (request ->> 'entryId')::uuid;
  if result is null then
    perform private.fail('not_found');
  end if;
  return result;
end
$$;

/* Las publicaciones aplicables salen de `operation_basis`, para que el criterio sea uno solo. */
create function public.quote_basis(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  if request ->> 'quotesOn' is null then
    perform private.fail('invalid_input', 'quotesOn');
  end if;
  return public.operation_basis(jsonb_build_object(
    'accountIds', '[]'::jsonb, 'quotesOn', request -> 'quotesOn', 'relatedEntryId', null
  )) - array['accounts', 'refundOf'];
end
$$;

/* Sumas de las cuentas nominales entre dos fechas. Un agregado puede exceder el rango de una partida. */
create function private.period_totals(first_day date, last_day date) returns jsonb
language sql stable set search_path = ''
as $$
  with period as (
    select * from public.journal_entries entry where entry.occurred_on between first_day and last_day
  ), measured as (
    -- Un asiento y su reversión dentro del período se anulan también en cobertura.
    select * from period entry
    where not exists (select from period other where other.reverses_id = entry.id or other.id = entry.reverses_id)
  )
  select jsonb_build_object(
    'from', first_day, 'to', last_day,
    'system', (
      select jsonb_object_agg(nominal.system_role, jsonb_build_object(
        'unit', nominal.unit, 'scale', known.scale, 'minor', total.minor::text))
      from public.accounts nominal
      join public.units known on known.code = nominal.unit
      cross join lateral (
        select coalesce(sum(posting.book_amount), 0) as minor
        from public.postings posting join period on period.id = posting.entry_id
        where posting.account_id = nominal.id
      ) total
      where nominal.system_role is not null
    ),
    'unmeasuredFx', (
      select coalesce(jsonb_agg(distinct listed.account), '[]')
      from measured, unnest(measured.unmeasured_fx) listed (account)
    ),
    'unmeasuredUf', (
      select coalesce(jsonb_agg(distinct listed.account), '[]')
      from measured, unnest(measured.unmeasured_uf) listed (account)
    )
  )
$$;

/* Todo lo que la aplicación necesita para el resumen, en una sola instantánea y sin valorizar. */
create function public.overview_basis(request jsonb default '{}') returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  today date := (now() at time zone 'America/Santiago')::date;
  basis jsonb;
begin
  perform private.require_owner();
  basis := public.operation_basis(jsonb_build_object(
    'accountIds', (
      select coalesce(jsonb_agg(account.id order by account.created_at, account.id), '[]')
      from public.accounts account where account.product_kind is not null
    ),
    'quotesOn', today, 'relatedEntryId', null
  ));
  return jsonb_build_object(
    'generatedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'today', today,
    'bookUnit', basis -> 'bookUnit', 'accounts', coalesce(nullif(basis -> 'accounts', 'null'), '[]'),
    'officialQuotes', basis -> 'officialQuotes',
    'month', private.period_totals(date_trunc('month', today)::date, today),
    'reviewCount', (select count(*) from private.review_states() states where states.status = 'pending')
  );
end
$$;

grant execute on function
  private.period_totals(date, date), public.get_account(jsonb), public.get_entry_detail(jsonb),
  public.quote_basis(jsonb), public.overview_basis(jsonb)
to authenticated;
