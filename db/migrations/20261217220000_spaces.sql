grant execute on function private.nominal_roles() to saldo_ledger;

-- Alta de un espacio propio, sin copiar escenarios ni aceptar una identidad del cliente.
create table public.space_preferences (
  owner_id uuid primary key references public.owners,
  mfa_required boolean not null default true,
  timezone text not null default 'America/Santiago' check (timezone = 'America/Santiago'),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.space_preferences enable row level security;
revoke all on public.space_preferences from public, anon, authenticated, service_role;
create policy owner_select on public.space_preferences for select to authenticated, saldo_ledger
  using (owner_id = (select private.current_owner()));
create policy ledger_insert on public.space_preferences for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()) and mfa_required);
grant select on public.space_preferences to authenticated, saldo_ledger;
grant insert on public.space_preferences to saldo_ledger;
create trigger append_only before update or delete or truncate on public.space_preferences
  for each statement execute function private.reject_change();

-- Solo el rol sin login de las RPC puede dar el alta; no puede borrar ni modificar propietarios.
grant insert on public.owners, private.identity_links to saldo_ledger;
create policy ledger_onboarding on public.owners for insert to saldo_ledger with check ((select auth.uid()) is not null);
create policy ledger_onboarding on private.identity_links for insert to saldo_ledger
  with check (subject = (select auth.uid()) and revoked_at is null);

create function private.read_space(request jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare owner uuid := private.current_owner(); result jsonb;
begin
  perform private.require_keys(request, variadic array[]::text[]);
  if (select auth.uid()) is null then perform private.fail('unauthenticated'); end if;
  if owner is null then return jsonb_build_object('state', 'uninitialized'); end if;
  select jsonb_build_object('state', 'ready', 'baseUnit', o.base_unit,
    'timezone', coalesce(p.timezone, 'America/Santiago'), 'mfaRequired', coalesce(p.mfa_required, false))
  into result from public.owners o left join public.space_preferences p on p.owner_id=o.id where o.id=owner;
  return result;
end $$;

create function private.initialize_space(request jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_subject text := (select auth.uid()); owner uuid; base text;
begin
  perform private.require_keys(request, 'baseUnit', 'initialCategories');
  if v_subject is null then perform private.fail('unauthenticated'); end if;
  base := private.read_text(request->'baseUnit', '^[A-Z]{3}$');
  if not exists(select from public.units where code=base and kind='currency') or
    jsonb_typeof(request->'initialCategories') is distinct from 'boolean' then
    perform private.fail('invalid_input');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('onboarding:' || v_subject, 0));
  owner := private.current_owner();
  if owner is not null then
    if not exists(select from public.owners where id=owner and base_unit=base) then perform private.fail('already_opened'); end if;
    return private.read_space('{}'::jsonb);
  end if;
  if exists(select from private.identity_links where identity_links.subject=v_subject) then
    perform private.fail('unauthenticated');
  end if;
  owner := gen_random_uuid();
  insert into public.owners(id, base_unit) values(owner, base);
  insert into private.identity_links(owner_id, subject, reason) values(owner, v_subject, 'Inicio de espacio propio');
  insert into public.accounts(owner_id, system_role, unit)
  select owner, role, base from unnest(private.nominal_roles()) role;
  insert into public.space_preferences(owner_id) values(owner);
  if private.current_owner() is null then perform private.fail('unauthenticated'); end if;
  if (request->>'initialCategories')::boolean then
    insert into public.categories(owner_id, parent_id, name)
    select owner, null, label from unnest(array['Alimentación','Vivienda','Transporte','Salud','Educación','Ocio','Otros']) label;
  end if;
  insert into public.audit_events(owner_id, actor, action, entity_id, detail)
    values(owner, v_subject, 'initialize_space', owner, jsonb_build_object('baseUnit',base));
  return private.read_space('{}'::jsonb);
end $$;

-- Se persiste una exigencia, nunca una excepción. Si aún no hay espacio, el alta la fija igualmente.
create function private.require_space_mfa(request jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare owner uuid := private.current_owner();
begin
  perform private.require_keys(request, variadic array[]::text[]);
  if (select auth.uid()) is null then perform private.fail('unauthenticated'); end if;
  if owner is not null then
    insert into public.space_preferences(owner_id) values(owner) on conflict do nothing;
  end if;
  return jsonb_build_object('required', true);
end $$;

create function public.read_space(request jsonb) returns jsonb language sql set search_path='' as $$ select private.read_space(request) $$;
revoke all on function public.read_space(jsonb) from public, anon, service_role;
grant execute on function public.read_space(jsonb) to authenticated;

create function public.initialize_space(request jsonb) returns jsonb language sql set search_path='' as $$ select private.initialize_space(request) $$;
revoke all on function public.initialize_space(jsonb) from public, anon, service_role;
grant execute on function public.initialize_space(jsonb) to authenticated;

create function public.require_space_mfa(request jsonb) returns jsonb language sql set search_path='' as $$ select private.require_space_mfa(request) $$;
revoke all on function public.require_space_mfa(jsonb) from public, anon, service_role;
grant execute on function public.require_space_mfa(jsonb) to authenticated;

revoke all on function private.read_space(jsonb), private.initialize_space(jsonb), private.require_space_mfa(jsonb)
  from public, anon, service_role;
grant execute on function private.read_space(jsonb), private.initialize_space(jsonb), private.require_space_mfa(jsonb)
  to authenticated;

grant create on schema private to saldo_ledger;
alter function private.read_space(jsonb) owner to saldo_ledger;
alter function private.initialize_space(jsonb) owner to saldo_ledger;
alter function private.require_space_mfa(jsonb) owner to saldo_ledger;
revoke create on schema private from saldo_ledger;
-- Exportación del propietario actual. No incluye Auth, vínculos de identidad ni secretos.
create function private.export_space(request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  owner uuid := private.current_owner(); item text; numeric_fields text; content jsonb;
  result jsonb := '{}'::jsonb;
  allowed constant text[] := array['official_quotes','owners','space_preferences','connections','reviews','review_dismissals','audit_events','accounts','opening_declarations','journal_entries','postings','categories','classifications','classification_splits','card_terms','card_statements','installment_plans','closing_payment_answers','recurrences','recurrence_versions','recurrence_ends','occurrence_resolutions','goals','goal_versions','goal_statuses','goal_reserves','loan_schedules','loan_installments','loan_settlements','loan_settlement_entries','planning_horizons','import_batches','import_records','import_decisions','source_links','category_rules','sync_runs','sync_results'];
begin
  perform private.require_keys(request, variadic array[]::text[]);
  if owner is null then perform private.fail('unauthenticated'); end if;
  -- Una tabla nueva no puede quedar silenciosamente fuera de la exportación.
  if exists(select from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r'
    and c.relname <> 'units' and not c.relname=any(allowed)) then
    perform private.fail('unavailable', 'export_schema');
  end if;
  foreach item in array allowed loop
    select string_agg(format('%L,t.%I::text',attname,attname),',') into numeric_fields
    from pg_attribute where attrelid=format('public.%I',item)::regclass and attnum>0 and not attisdropped
      and atttypid in ('bigint'::regtype,'numeric'::regtype);
    execute format('select coalesce(jsonb_agg(to_jsonb(t) || %s), ''[]''::jsonb) from public.%I t %s',
      case when numeric_fields is null then '''{}''::jsonb' else 'jsonb_build_object('||numeric_fields||')' end,
      item,case item when 'official_quotes' then '' when 'owners' then 'where t.id=$1' else 'where t.owner_id=$1' end)
    into content using owner;
    result := result || jsonb_build_object(item,content);
  end loop;
  return jsonb_build_object('format','saldo.export.v1','createdAt',private.instant(clock_timestamp()),'tables',result);
end $$;
revoke all on function private.export_space(jsonb) from public,anon,service_role;
grant execute on function private.export_space(jsonb) to authenticated;
create function public.export_space(request jsonb) returns jsonb language sql set search_path='' as $$ select private.export_space(request) $$;
revoke all on function public.export_space(jsonb) from public,anon,service_role;
grant execute on function public.export_space(jsonb) to authenticated;
grant create on schema private to saldo_ledger;
alter function private.export_space(jsonb) owner to saldo_ledger;
revoke create on schema private from saldo_ledger;
