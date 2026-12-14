-- Pago de una cuota: el capital disminuye la deuda; el interés, las comisiones y los seguros son gasto y no la disminuyen.
-- Un pago sin `charges` se construye igual que antes, así que los asientos ya guardados no cambian.

/* -------------------------------------------------- Cuenta nominal de seguros */

/* Cuentas nominales de cada propietario. */
create function private.nominal_roles() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'opening_balance', 'income', 'expense', 'fees', 'interest', 'insurance', 'fx_gain', 'fx_loss', 'uf_gain', 'uf_loss',
    'rounding_gain', 'rounding_loss'
  ]
$$;

alter table public.accounts alter column class set expression as (
  case
    when product_kind in (
      'checking', 'demand', 'cash', 'savings', 'investment', 'physical_asset', 'loan_granted'
    ) then 'asset'
    when product_kind in ('credit_card', 'personal_loan', 'consumer_loan', 'mortgage') then 'liability'
    when system_role = 'opening_balance' then 'equity'
    when system_role in ('income', 'fx_gain', 'uf_gain', 'rounding_gain') then 'income'
    when system_role in ('expense', 'fees', 'interest', 'insurance', 'fx_loss', 'uf_loss', 'rounding_loss') then 'expense'
  end
);

insert into public.accounts (owner_id, system_role, unit)
select owner.id, 'insurance', owner.base_unit from public.owners owner;

create or replace function private.provision_owner(p_subject text, p_base_unit text, p_reason text) returns uuid
language plpgsql set search_path = ''
as $$
declare
  new_owner uuid;
begin
  insert into public.owners (base_unit) values (p_base_unit) returning id into new_owner;
  insert into private.identity_links (owner_id, subject, reason) values (new_owner, p_subject, p_reason);
  insert into public.accounts (owner_id, system_role, unit)
  select new_owner, role, p_base_unit from unnest(private.nominal_roles()) role;
  insert into public.audit_events (owner_id, actor, action, entity_id, detail)
  values (new_owner, 'admin:' || session_user, 'provision_owner', new_owner, jsonb_build_object('reason', p_reason));
  return new_owner;
end
$$;

-- `verify_ledger` contaba once cuentas nominales. Se cambia solo esa cifra, sin volver a copiar la función.
do $$
declare
  definition text := pg_get_functiondef('private.verify_ledger()'::regprocedure);
  counted constant text := ') <> 11 then';
begin
  if cardinality(string_to_array(definition, counted)) <> 2 then
    raise exception 'verify_ledger no tiene el recuento esperado';
  end if;
  execute replace(definition, counted, ') <> cardinality(private.nominal_roles()) then');
end
$$;

/* -------------------------------------------------- Intención */

create type private.loan_charge as (role text, amount private.money);
alter type private.operation add attribute charges private.loan_charge[];

/* Cargos declarados, siempre en el mismo orden y al menos uno. */
create function private.read_charges(value jsonb) returns private.loan_charge[]
language plpgsql stable set search_path = ''
as $$
declare
  result private.loan_charge[] := '{}';
  role text;
begin
  perform private.require_keys(value, 'interest', 'fees', 'insurance');
  foreach role in array array['interest', 'fees', 'insurance'] loop
    if value -> role <> 'null' then
      result := result || row(role, private.read_positive_money(value -> role))::private.loan_charge;
    end if;
  end loop;
  if cardinality(result) = 0 then
    perform private.fail('invalid_input', 'charges');
  end if;
  return result;
end
$$;

/* Lee la intención igual que antes; `charges` es opcional y solo existe en el pago de una deuda. */
alter function private.read_operation(jsonb) rename to read_plain_operation;
create function private.read_operation(value jsonb) returns private.operation
language plpgsql stable set search_path = ''
as $$
declare
  result private.operation;
begin
  if value ->> 'type' is distinct from 'debt_payment' or not value ? 'charges' then
    return private.read_plain_operation(value);
  end if;
  result := private.read_plain_operation(value - 'charges');
  result.charges := private.read_charges(value -> 'charges');
  return result;
end
$$;

/* -------------------------------------------------- Construcción */

/* Espejo de `allocate`: cocientes truncados y las unidades restantes, de a una, a los mayores residuos. */
create function private.allocate(total numeric, weights numeric[]) returns numeric[]
language sql immutable set search_path = ''
as $$
  with parts as (
    select listed.ordinal, div(abs(total) * listed.weight, totals.weight) as units,
      mod(abs(total) * listed.weight, totals.weight) as remainder
    from unnest(weights) with ordinality listed (weight, ordinal)
    cross join (select sum(item) as weight from unnest(weights) item) totals
  ), ranked as (
    select parts.*, row_number() over (order by parts.remainder desc, parts.ordinal) as place,
      abs(total) - sum(parts.units) over () as missing
    from parts
  )
  select array_agg(
    case when total < 0 then -1 else 1 end * (ranked.units + case when ranked.place <= ranked.missing then 1 else 0 end)
    order by ranked.ordinal)
  from ranked
$$;

create or replace function private.build_transfer(entry private.built_entry, operation private.operation)
returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  sender private.account_state := entry.accounts[1];
  receiver private.account_state := entry.accounts[2];
  charge numeric := coalesce((operation.fee).minor, 0);
  charges private.loan_charge[] := coalesce(operation.charges, '{}');
  declared private.loan_charge;
  -- Todo lo que cubre el pago, en la unidad de destino: capital, interés y cargos.
  settled numeric := (operation.amount_in).minor;
  weights numeric[] := '{}';
  books numeric[];
  total numeric;
  sent numeric;
  received numeric;
begin
  if sender.id = receiver.id then
    perform private.fail('invalid_input', 'same_account');
  elsif sender.class <> 'asset'
    or receiver.class <> (case operation.type when 'own_transfer' then 'asset' else 'liability' end) then
    perform private.fail('invalid_input', 'account_class');
  elsif (operation.amount).unit <> sender.unit or (operation.amount_in).unit <> receiver.unit
    or coalesce((operation.fee).unit, sender.unit) <> sender.unit then
    perform private.fail('unit_mismatch');
  elsif cardinality(charges) > 0 and exists (
    select from public.accounts card where card.id = receiver.id and card.product_kind = 'credit_card'
  ) then
    -- El interés de una tarjeta aumenta la deuda al facturarse; registrarlo también al pagar lo contaría dos veces.
    perform private.fail('invalid_input', 'card_charges');
  end if;
  foreach declared in array charges loop
    if (declared.amount).unit <> receiver.unit then
      perform private.fail('unit_mismatch');
    end if;
    weights := weights || (declared.amount).minor::numeric;
    settled := settled + (declared.amount).minor;
  end loop;
  settled := private.in_range(settled);
  if sender.unit = receiver.unit and (operation.amount).minor <> settled then
    perform private.fail('unbalanced', 'transfer_amounts');
  end if;

  if operation.type = 'own_transfer' and sender.unit = receiver.unit and sender.unit <> entry.base_unit then
    entry := private.carry_over(entry, (operation.amount).minor);
    if charge > 0 then
      -- La comisión sí usa el saldo: se valoriza a la tasa de la operación.
      entry := private.move(entry, 1, -charge);
      entry := private.add_nominal(entry, 'fees', -entry.value);
    end if;
    return entry;
  end if;

  -- La comisión absorbe el redondeo conjunto, para que no aparezca como diferencia de cambio.
  entry := private.move(entry, 1, -((operation.amount).minor + charge));
  total := -entry.value;
  sent := (operation.amount).minor;
  if sender.unit <> entry.base_unit then
    sent := private.in_range(private.convert_amount(
      sent, (private.quote_for(entry, sender.unit)).rate, sender.unit, entry.base_unit));
  end if;
  entry := private.move(entry, 2, (operation.amount_in).minor);
  received := entry.value;
  if charge > 0 then
    entry := private.add_nominal(entry, 'fees', total - sent);
  end if;
  if cardinality(charges) > 0 then
    -- El pago se convierte completo y los cargos se reparten lo que no es capital: convertirlos por separado sumaría un
    -- redondeo por cada uno.
    received := settled;
    if receiver.unit <> entry.base_unit then
      received := private.in_range(private.convert_amount(
        settled, (private.quote_for(entry, receiver.unit)).rate, receiver.unit, entry.base_unit));
    end if;
    books := private.allocate(received - entry.value, weights);
    for i in 1 .. cardinality(charges) loop
      if books[i] <> 0 then
        entry := private.add_nominal(entry, charges[i].role, books[i]);
      end if;
    end loop;
  end if;
  -- En el pago en pesos de una deuda en UF, los UF deben ser los más cercanos a los pesos pagados, aunque ambos importes
  -- ya coincidan en pesos. Cualquier otra diferencia puede ser un interés, una comisión o un pago incompleto.
  if operation.type = 'debt_payment' and sender.unit = entry.base_unit and receiver.unit = 'CLF' then
    if private.is_nearest(
      settled, receiver.unit, (operation.amount).minor, sender.unit,
      (private.quote_for(entry, receiver.unit)).rate) is not true then
      perform private.fail('review_required', 'uf_settlement_difference');
    elsif sent = received then
      return entry;
    end if;
    return private.add_nominal(
      entry, case when sent > received then 'rounding_loss' else 'rounding_gain' end, sent - received);
  end if;
  -- Los demás traspasos entre pesos y UF exigen coincidencia exacta.
  if sent <> received and (
    (sender.unit = 'CLF' and receiver.unit = entry.base_unit)
    or (receiver.unit = 'CLF' and sender.unit = entry.base_unit)
  ) then
    perform private.fail('review_required', 'uf_settlement_difference');
  end if;
  return private.add_difference(entry, sent - received, false);
end
$$;

grant execute on function
  private.read_charges(jsonb), private.read_operation(jsonb), private.allocate(numeric, numeric[])
to saldo_ledger;
