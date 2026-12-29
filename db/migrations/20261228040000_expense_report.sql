-- Lectura de compras por unidad y categoría, antes de devoluciones.
create function public.expense_report(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  owner uuid := private.current_owner();
  first_day date := (request ->> 'from')::date;
  last_day date := (request ->> 'to')::date;
  selected text := request ->> 'category';
  selected_unit text := request ->> 'unit';
  page integer := coalesce((request ->> 'page')::integer, 1);
begin
  perform private.require_owner();
  if first_day is null or last_day is null or last_day - first_day not between 0 and 31
    or page not between 1 and 10000 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  return (
    with parts as materialized (
      select e.id, e.occurred_on as day, e.description, 'ledger' as source,
        coalesce(s.unit, purchase.unit) as unit, s.category_id,
        coalesce(s.amount, purchase.amount)::numeric as amount
      from public.journal_entries e
      cross join lateral (
        select p.unit, -sum(p.amount) as amount
        from public.postings p join public.accounts a on a.id = p.account_id
        where p.entry_id = e.id and a.product_kind is not null
        group by p.unit
      ) purchase
      left join public.classification_splits s on s.classification_id = (
        select c.id from public.classifications c where c.entry_id = e.id
        order by c.version desc limit 1
      )
      where e.owner_id = owner and e.kind = 'expense' and e.occurred_on between first_day and last_day
        and not exists (select from public.journal_entries r where r.reverses_id = e.id)
      union all
      select h.id, h.bank_date, h.description, 'statement', h.unit, latest.category_id, -h.amount::numeric
      from public.statement_history h
      left join lateral (
        select sc.category_id from public.statement_categories sc where sc.statement_id = h.id
        order by sc.version desc limit 1
      ) latest on true
      where h.owner_id = owner and h.treatment = 'expense' and h.bank_date between first_day and last_day
    ), purchases as (
      select id, day, description, source, unit, category_id, sum(amount) as amount
      from parts group by id, day, description, source, unit, category_id
    ), groups as (
      select p.unit, p.category_id, sum(p.amount) as amount,
        coalesce(sum(p.amount) filter (where source = 'statement'), 0) as historical,
        count(*) as count
      from purchases p group by p.unit, p.category_id
    ), selected_rows as (
      select p.* from purchases p
      where p.unit = selected_unit and coalesce(p.category_id::text, 'sin-categoria') = selected
      order by p.day desc, p.source, p.id
      offset ((page - 1) * 15) limit 15
    )
    select jsonb_build_object(
      'groups', coalesce((select jsonb_agg(jsonb_build_object(
        'categoryId', g.category_id, 'amount', jsonb_build_object('unit', g.unit, 'scale', u.scale, 'minor', g.amount::text),
        'historical', jsonb_build_object('unit', g.unit, 'scale', u.scale, 'minor', g.historical::text), 'count', g.count
      ) order by g.unit, g.amount desc, g.category_id) from groups g join public.units u on u.code = g.unit), '[]'),
      'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'date', r.day, 'description', r.description,
        'source', r.source, 'amount', private.money_json(r.unit, r.amount)
      ) order by r.day desc, r.source, r.id) from selected_rows r), '[]')
    )
  );
end
$$;

revoke all on function public.expense_report(jsonb) from public, anon, service_role;
grant execute on function public.expense_report(jsonb) to authenticated;
