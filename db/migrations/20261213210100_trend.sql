-- Evolución mensual: los mismos totales del resumen, mes a mes y en una sola instantánea.

/*
 * Del más antiguo al actual, que termina hoy. No empieza antes del mes de la primera apertura: ahí no hay datos, y un cero
 * afirmaría algo que no se sabe.
 */
create function public.trend_basis(request jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  today date := (now() at time zone 'America/Santiago')::date;
  wanted integer := private.read_integer(request -> 'months', 1, 24);
begin
  perform private.require_owner();
  return (
    select jsonb_build_object(
      'bookUnit', owner.base_unit,
      'months', (
        select coalesce(jsonb_agg(private.period_totals(
          month.first_day::date, least((month.first_day + interval '1 month')::date - 1, today)
        ) order by month.first_day), '[]')
        from generate_series(
          greatest(
            date_trunc('month', today::timestamp) - make_interval(months => wanted - 1),
            (select date_trunc('month', min(account.opened_on)::timestamp) from public.accounts account
              where account.product_kind is not null)
          ),
          date_trunc('month', today::timestamp), interval '1 month'
        ) month (first_day)
        where exists (select from public.accounts account where account.product_kind is not null)
      )
    )
    from public.owners owner
  );
end
$$;

grant execute on function private.read_integer(jsonb, integer, integer), public.trend_basis(jsonb) to authenticated;
