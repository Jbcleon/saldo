-- Motor contable en SQL: reconstruye cada asiento a partir de su intención y de los saldos anteriores, con las mismas
-- reglas que `src/domain/ledger`. Nada de lo que envía el cliente se acepta como partida: solo se compara con esto.
-- Los errores salen como `message` de la excepción, con los códigos de `src/contracts/errors.ts`.

create type private.money as (unit text, minor bigint);
create type private.quote as (
  base text, quote text, rate numeric, quoted_on date, source text, reference text, provider text
);
/* Intención. `account_id` es el origen en transferencias y pagos; `amount` es lo que sale. */
create type private.operation as (
  type text, account_id uuid, to_account_id uuid, amount private.money, amount_in private.money, fee private.money,
  related_entry_id uuid, portion private.money, quotes private.quote[]
);
create type private.account_state as (
  id uuid, unit text, class text, opening_known boolean, version bigint, quantity numeric, cost numeric
);
create type private.posting_row as (
  account_id uuid, system_role text, unit text, amount numeric, book_amount numeric, fx private.quote, valuation text
);
/* Asiento en construcción. `value` es el valor contable del último movimiento. */
create type private.built_entry as (
  base_unit text, occurred_on date, verifying boolean, quotes private.quote[], accounts private.account_state[],
  movements private.posting_row[], adjustments private.posting_row[], differences private.posting_row[],
  unmeasured_fx uuid[], unmeasured_uf uuid[], value numeric
);

/* -------------------------------------------------- Lectura estricta */

create function private.fail(code text, detail text default '') returns void
language plpgsql immutable set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = code, detail = detail;
end
$$;

/* Exige un objeto con exactamente esas claves, como `strictObject`. */
create function private.require_keys(value jsonb, variadic keys text[]) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if value is null or jsonb_typeof(value) <> 'object' or not value ?& keys
    or (select count(*) from jsonb_object_keys(value)) <> cardinality(keys) then
    perform private.fail('invalid_input', 'object');
  end if;
end
$$;

/* Texto obligatorio con su patrón completo. Nunca convierte un número o un booleano. */
create function private.read_text(value jsonb, pattern text) returns text
language plpgsql immutable set search_path = ''
as $$
begin
  if value is null or jsonb_typeof(value) <> 'string' or (value #>> '{}') !~ pattern then
    perform private.fail('invalid_input', 'text');
  end if;
  return value #>> '{}';
end
$$;

-- Los identificadores y las fechas tienen una sola forma escrita: la huella se calcula sobre el texto recibido y la
-- verificación la recalcula desde las filas. Por eso no se aceptan mayúsculas ni el año 0000.
create function private.read_uuid(value jsonb) returns uuid
language sql immutable set search_path = ''
as $$ select private.read_text(value, '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')::uuid $$;

create function private.read_date(value jsonb) returns date
language sql stable set search_path = ''
as $$ select to_date(private.read_text(value, '^(?!0000)\d{4}-\d{2}-\d{2}$'), 'YYYY-MM-DD') $$;

create function private.read_label(value jsonb) returns private.label
language sql immutable set search_path = ''
as $$ select private.read_text(value, '')::private.label $$;

create function private.read_array(value jsonb, smallest integer, largest integer) returns jsonb
language plpgsql immutable set search_path = ''
as $$
begin
  if value is null or jsonb_typeof(value) <> 'array'
    or jsonb_array_length(value) not between smallest and largest then
    perform private.fail('invalid_input', 'array');
  end if;
  return value;
end
$$;

/* Importe exacto: entero como texto, con la escala de su unidad. */
create function private.read_money(value jsonb) returns private.money
language plpgsql stable set search_path = ''
as $$
declare
  result private.money;
begin
  perform private.require_keys(value, 'unit', 'scale', 'minor');
  result.unit := private.read_text(value -> 'unit', '^[A-Z]{3}$');
  if not exists (
    select from public.units known where known.code = result.unit and to_jsonb(known.scale) = value -> 'scale'
  ) then
    perform private.fail('invalid_input', 'unit');
  end if;
  result.minor := private.read_text(value -> 'minor', '^(0|-?[1-9]\d{0,18})$')::bigint;
  if result.minor < -9223372036854775807 then
    perform private.fail('out_of_range');
  end if;
  return result;
end
$$;

create function private.read_positive_money(value jsonb) returns private.money
language plpgsql stable set search_path = ''
as $$
declare
  result private.money := private.read_money(value);
begin
  if result.minor <= 0 then
    perform private.fail('invalid_input', 'must_be_positive');
  end if;
  return result;
end
$$;

create function private.read_quote(value jsonb) returns private.quote
language plpgsql stable set search_path = ''
as $$
declare
  result private.quote;
begin
  perform private.require_keys(value - 'provider', 'base', 'quote', 'rate', 'date', 'source', 'reference');
  result.base := private.read_text(value -> 'base', '^[A-Z]{3}$');
  result.quote := private.read_text(value -> 'quote', '^[A-Z]{3}$');
  result.rate := private.read_text(value -> 'rate', '^(?=.*[1-9])(0|[1-9]\d{0,11})(\.\d{1,12})?$')::numeric;
  result.quoted_on := private.read_date(value -> 'date');
  result.source := private.read_text(value -> 'source', '^(operation|official|manual)$');
  if value -> 'reference' <> 'null' then
    result.reference := private.read_text(value -> 'reference', '^.{0,200}$');
  end if;
  if value ? 'provider' then
    result.provider := private.read_text(value -> 'provider', '^(sii_uf|bcch_fx)$');
  end if;
  if result.base = result.quote
    or (select count(*) from public.units known where known.code in (result.base, result.quote)) <> 2 then
    perform private.fail('invalid_input', 'quote');
  end if;
  return result;
end
$$;

/* Espejo de `OperationDetailsSchema`. */
create function private.read_operation(value jsonb) returns private.operation
language plpgsql stable set search_path = ''
as $$
declare
  result private.operation;
begin
  result.type := private.read_text(value -> 'type', '^(expense|income|own_transfer|debt_payment|refund)$');
  if result.type in ('own_transfer', 'debt_payment') then
    perform private.require_keys(
      value, 'type', 'fxQuotes', 'fromAccountId', 'toAccountId', 'amountOut', 'amountIn', 'fee');
    result.account_id := private.read_uuid(value -> 'fromAccountId');
    result.to_account_id := private.read_uuid(value -> 'toAccountId');
    result.amount := private.read_positive_money(value -> 'amountOut');
    result.amount_in := private.read_positive_money(value -> 'amountIn');
    if value -> 'fee' <> 'null' then
      result.fee := private.read_positive_money(value -> 'fee');
    end if;
  else
    if result.type = 'refund' then
      perform private.require_keys(
        value, 'type', 'fxQuotes', 'accountId', 'amount', 'relatedEntryId', 'historicalPortion');
      result.related_entry_id := private.read_uuid(value -> 'relatedEntryId');
      if value -> 'historicalPortion' <> 'null' then
        perform private.require_keys(value -> 'historicalPortion', 'amount', 'reference');
        perform private.read_label(value #> '{historicalPortion,reference}');
        result.portion := private.read_positive_money(value #> '{historicalPortion,amount}');
      end if;
    else
      perform private.require_keys(value, 'type', 'fxQuotes', 'accountId', 'amount');
    end if;
    result.account_id := private.read_uuid(value -> 'accountId');
    result.amount := private.read_positive_money(value -> 'amount');
  end if;
  result.quotes := array(
    select private.read_quote(item)
    from jsonb_array_elements(private.read_array(value -> 'fxQuotes', 0, 4)) with ordinality listed (item, ordinal)
    order by ordinal
  );
  return result;
end
$$;

/* -------------------------------------------------- Aritmética exacta */

/* Mitad lejos de cero, sin pasar por una división decimal truncada. */
create function private.divide_rounded(num numeric, den numeric) returns numeric
language sql immutable set search_path = ''
as $$ select sign(num) * div(2 * abs(num) + den, 2 * den) $$;

/* Convierte con un único redondeo, al final. `round(numeric)` también aleja la mitad de cero. */
create function private.convert_amount(amount numeric, rate numeric, from_unit text, to_unit text) returns numeric
language sql stable set search_path = ''
as $$
  select round(amount * rate * ('1e' || (target.scale - origin.scale))::numeric)
  from public.units origin, public.units target
  where origin.code = from_unit and target.code = to_unit
$$;

/*
 * Indica si `minor` es la cantidad representable más cercana a `paid` con esa tasa. La tolerancia no es fija: resulta de
 * las escalas y de la tasa. Se compara sin dividir, con la mitad lejos de cero; ambos importes son positivos.
 */
create function private.is_nearest(minor numeric, from_unit text, paid numeric, to_unit text, rate numeric)
returns boolean
language sql stable set search_path = ''
as $$
  select (2 * minor - 1) * rate <= 2 * scaled.paid and 2 * scaled.paid < (2 * minor + 1) * rate
  from public.units origin, public.units target
  cross join lateral (select paid * ('1e' || (origin.scale - target.scale))::numeric as paid) scaled
  where origin.code = from_unit and target.code = to_unit
$$;

/* Rango simétrico de `Money`, también para la suma de una cuenta. */
create function private.in_range(minor numeric) returns numeric
language plpgsql immutable set search_path = ''
as $$
begin
  if abs(minor) > 9223372036854775807 then
    perform private.fail('out_of_range');
  end if;
  return minor;
end
$$;

/*
 * `carryingValue` del dominio en dos partes. Al mover `delta`, una porción reduce el saldo y se lleva su costo promedio;
 * el resto abre saldo y se valoriza aparte.
 */
create function private.opened_by(quantity numeric, delta numeric) returns numeric
language sql immutable set search_path = ''
as $$
  select case
    when quantity = 0 or delta = 0 or sign(quantity) = sign(delta) then delta
    when abs(delta) <= abs(quantity) then 0
    else quantity + delta
  end
$$;

create function private.released_cost(quantity numeric, cost numeric, delta numeric) returns numeric
language sql immutable set search_path = ''
as $$
  select case
    when quantity = 0 or delta = 0 or sign(quantity) = sign(delta) then 0
    when abs(delta) <= abs(quantity) then -private.divide_rounded(cost * abs(delta), abs(quantity))
    else -cost
  end
$$;

create function private.money_json(unit text, minor numeric) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('unit', known.code, 'scale', known.scale, 'minor', trunc(private.in_range(minor))::text)
  from public.units known where known.code = unit
$$;

create function private.quote_json(value private.quote) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when value.rate is not null then jsonb_build_object(
    'base', value.base, 'quote', value.quote, 'rate', value.rate::text, 'date', value.quoted_on,
    'source', value.source, 'reference', value.reference
  ) || case when value.provider is null then '{}' else jsonb_build_object('provider', value.provider) end end
$$;

/* -------------------------------------------------- Estado anterior a un asiento */

-- `before` es el número del asiento que se construye: solo cuentan los anteriores. Así el mismo cálculo sirve para
-- escribir uno nuevo y para comprobar la historia de un respaldo.

/* La apertura se conoce si su asiento sigue vigente, o si se declaró saldo cero. Revertirla la vuelve desconocida. */
create function private.opening_known(account uuid, before integer default 2147483647) returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(bool_or(not exists (
    select from public.journal_entries reversal where reversal.reverses_id = opening.id and reversal.number < before
  )), (select declared.opening_known from public.accounts declared where declared.id = account))
  from public.journal_entries opening
  join public.postings posting on posting.entry_id = opening.id
  where opening.kind = 'opening' and posting.account_id = account and opening.number < before
$$;

/* Saldo con signo contable y contador de asientos. La versión no se guarda: se cuenta. */
create function private.position_of(
  account uuid, before integer default 2147483647, out version bigint, out quantity numeric, out cost numeric
)
language sql stable set search_path = ''
as $$
  select count(distinct posting.entry_id), coalesce(sum(posting.amount), 0), coalesce(sum(posting.book_amount), 0)
  from public.postings posting join public.journal_entries entry on entry.id = posting.entry_id
  where posting.account_id = account and entry.number < before
$$;

/* Importe clasificable de un asiento: su única partida de producto que no es ajuste, y el gasto o ingreso ordinario. */
create function private.movement_of(entry uuid, out unit text, out amount numeric, out ordinary numeric)
language sql stable set search_path = ''
as $$
  select
    min(posting.unit) filter (where account.product_kind is not null),
    abs(sum(posting.amount) filter (where account.product_kind is not null)),
    abs(coalesce(sum(posting.book_amount) filter (where account.system_role in ('income', 'expense')), 0))
  from public.postings posting
  join public.accounts account on account.id = posting.account_id
  where posting.entry_id = entry
$$;

/* Devoluciones vigentes de un gasto: la porción original respaldada, no lo que se liquidó, y el gasto que descontaron. */
create function private.refunded_of(
  expense uuid, before integer default 2147483647, out amount numeric, out book numeric
)
language sql stable set search_path = ''
as $$
  select coalesce(sum((refund.intent #>> '{historicalPortion,amount,minor}')::numeric), 0),
    coalesce(sum(movement.ordinary), 0)
  from public.journal_entries refund
  cross join lateral private.movement_of(refund.id) movement
  where refund.related_entry_id = expense and refund.number < before
    and not exists (
      select from public.journal_entries reversal where reversal.reverses_id = refund.id and reversal.number < before
    )
$$;

create function private.load_account(owner uuid, account uuid, before integer, verifying boolean)
returns private.account_state
language plpgsql stable set search_path = ''
as $$
declare
  result private.account_state;
  closed_on date;
begin
  select found_account.id, found_account.unit, found_account.class, found_account.closed_on
  into result.id, result.unit, result.class, closed_on
  from public.accounts found_account
  -- Una cuenta nominal no se puede usar como si fuera un producto.
  where found_account.id = account and found_account.owner_id = owner and found_account.product_kind is not null;
  if not found then
    perform private.fail('not_found', 'account');
  elsif closed_on is not null and not verifying then
    perform private.fail('account_closed');
  end if;
  result.opening_known := private.opening_known(account, before);
  select position.version, position.quantity, position.cost into result.version, result.quantity, result.cost
  from private.position_of(account, before) position;
  return result;
end
$$;

/* -------------------------------------------------- Construcción */

/*
 * Publicaciones aplicables a una fecha: la del día o, solo para el dólar observado (USD/CLP), la del viernes anterior si es
 * fin de semana. Los feriados no están en un calendario verificado, así que no se arrastra ninguna otra.
 */
create function private.applicable_quotes(applied_on date, unit text) returns setof public.official_quotes
language sql stable set search_path = ''
as $$
  select distinct on (official.base) official.*
  from public.official_quotes official
  where official.quote = unit and official.revoked_at is null and (
    official.published_for = applied_on or (
      official.provider = 'bcch_fx' and official.base = 'USD' and official.quote = 'CLP'
      and extract(isodow from official.published_for) = 5
      and applied_on - official.published_for between 1 and 2))
  order by official.base, official.published_for desc
$$;

/*
 * Espejo de `requireQuote`: la tasa preferida del par, vigente para la fecha según su fuente y, si es oficial, publicada.
 * Orden: la efectiva documentada, la oficial, la efectiva sin documentar y la manual. La UF no tiene tasa efectiva.
 */
create function private.quote_for(entry private.built_entry, unit text) returns private.quote
language plpgsql stable set search_path = ''
as $$
declare
  result private.quote;
  matches integer;
begin
  select count(*) over same_rank, listed.base, listed.quote, listed.rate, listed.quoted_on, listed.source,
    listed.reference, listed.provider
  into matches, result.base, result.quote, result.rate, result.quoted_on, result.source, result.reference,
    result.provider
  from unnest(entry.quotes) listed
  cross join lateral (
    select case listed.source
      when 'official' then 1
      when 'manual' then 3
      else case when listed.reference is not null and listed.base <> 'CLF' then 0 else 2 end
    end as place
  ) preference
  where listed.base = unit and listed.quote = entry.base_unit
  window same_rank as (partition by preference.place)
  order by preference.place limit 1;
  if not found then
    perform private.fail('review_required', 'fx_missing');
  elsif matches > 1 then
    perform private.fail('invalid_input', 'duplicated_quote');
  end if;

  if result.quoted_on > entry.occurred_on then
    perform private.fail('review_required', 'future_quote');
  elsif result.quote = 'CLF' then
    perform private.fail('review_required', 'official_uf_cross_quote_required');
  elsif result.base = 'CLF' then
    if result.source <> 'official' or result.provider is distinct from 'sii_uf' or result.quote <> 'CLP'
      or result.reference is null then
      perform private.fail('review_required', 'official_uf_required');
    elsif result.quoted_on <> entry.occurred_on then
      perform private.fail('review_required', 'uf_date');
    end if;
  elsif result.source = 'official' and (result.provider is distinct from 'bcch_fx' or result.reference is null) then
    perform private.fail('review_required', 'official_source_required');
  elsif result.quoted_on <> entry.occurred_on and not (
    result.source = 'official' and result.base = 'USD' and result.quote = 'CLP'
    and extract(isodow from result.quoted_on) = 5
    and entry.occurred_on - result.quoted_on <= 2
  ) then
    perform private.fail('review_required', 'quote_date');
  end if;

  -- Debe ser la publicación aplicable a esa fecha. Al verificar la historia basta con que haya existido: una corrección
  -- posterior no invalida los asientos que ya la usaron.
  if result.source = 'official' and not exists (
    select from (
      select * from private.applicable_quotes(entry.occurred_on, entry.base_unit)
      union all select * from public.official_quotes where entry.verifying
    ) official
    where official.provider = result.provider and official.base = result.base and official.quote = result.quote
      -- Como texto, igual que el motor: `950` y `950.00` son el mismo número, pero no la tasa publicada.
      and official.published_for = result.quoted_on and official.rate::text = result.rate::text
      and official.reference = result.reference
  ) then
    perform private.fail('review_required', 'official_quote_unverified');
  end if;
  return result;
end
$$;

create function private.add_nominal(entry private.built_entry, role text, minor numeric) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  posting private.posting_row;
begin
  posting.system_role := role;
  posting.unit := entry.base_unit;
  posting.amount := private.in_range(minor);
  posting.book_amount := minor;
  if role in ('fx_gain', 'fx_loss', 'uf_gain', 'uf_loss', 'rounding_gain', 'rounding_loss') then
    entry.differences := entry.differences || posting;
  else
    entry.movements := entry.movements || posting;
  end if;
  return entry;
end
$$;

/* Débito: pérdida. Crédito: ganancia. El reajuste de la UF va en cuentas propias. */
create function private.add_difference(entry private.built_entry, minor numeric, is_uf boolean)
returns private.built_entry
language sql stable set search_path = ''
as $$
  select case when minor = 0 then entry else private.add_nominal(
    entry, case when is_uf then 'uf_' else 'fx_' end || case when minor > 0 then 'loss' else 'gain' end, minor) end
$$;

create function private.mark_unmeasured(entry private.built_entry, index integer) returns private.built_entry
language plpgsql immutable set search_path = ''
as $$
declare
  account private.account_state := entry.accounts[index];
begin
  if account.unit = 'CLF' and not account.id = any (entry.unmeasured_uf) then
    entry.unmeasured_uf := entry.unmeasured_uf || account.id;
  elsif account.unit <> 'CLF' and not account.id = any (entry.unmeasured_fx) then
    entry.unmeasured_fx := entry.unmeasured_fx || account.id;
  end if;
  return entry;
end
$$;

/* Agrega una partida de producto y actualiza el saldo. Un ajuste de costo no mueve cantidad. */
create function private.add_posting(
  entry private.built_entry, index integer, minor numeric, book numeric, fx private.quote, valuation text
) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  posting private.posting_row;
  account private.account_state := entry.accounts[index];
begin
  posting.account_id := account.id;
  posting.unit := account.unit;
  posting.amount := private.in_range(minor);
  posting.book_amount := private.in_range(book);
  posting.fx := fx;
  posting.valuation := valuation;
  if minor = 0 then
    entry.adjustments := entry.adjustments || posting;
  else
    entry.movements := entry.movements || posting;
  end if;
  account.quantity := account.quantity + minor;
  account.cost := account.cost + book;
  entry.accounts[index] := account;
  return entry;
end
$$;

/* Mueve `minor` a la tasa de la operación y separa el ajuste al costo histórico. Deja su valor en `value`. */
create function private.move(entry private.built_entry, index integer, minor numeric) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  account private.account_state := entry.accounts[index];
  fx private.quote;
  adjustment numeric;
begin
  if account.unit = entry.base_unit then
    entry := private.add_posting(entry, index, minor, minor, null, null);
    entry.value := minor;
    return entry;
  end if;
  fx := private.quote_for(entry, account.unit);
  entry.value := private.in_range(private.convert_amount(minor, fx.rate, account.unit, entry.base_unit));
  entry := private.add_posting(entry, index, minor, entry.value, fx, null);
  if not account.opening_known then
    -- El signo de una apertura desconocida no se deduce de la clase de cuenta.
    return private.mark_unmeasured(entry, index);
  end if;
  adjustment := private.released_cost(account.quantity, account.cost, minor) + private.convert_amount(
    private.opened_by(account.quantity, minor), fx.rate, account.unit, entry.base_unit) - entry.value;
  if adjustment <> 0 then
    entry := private.add_posting(entry, index, 0, adjustment, null, null);
    entry := private.add_difference(entry, -adjustment, account.unit = 'CLF');
  end if;
  return entry;
end
$$;

/*
 * Transferencia propia en la misma moneda: traslada cantidad y costo exactos, sin inventar una tasa. Solo el excedente que
 * abre un sobregiro necesita cotización, y solo cubrir un sobregiro del destino realiza una diferencia.
 */
create function private.carry_over(entry private.built_entry, minor numeric) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  sender private.account_state := entry.accounts[1];
  receiver private.account_state := entry.accounts[2];
  opened numeric := private.opened_by(sender.quantity, -minor);
  cost numeric;
  adjustment numeric;
begin
  if not sender.opening_known then
    perform private.fail('review_required', 'carryover_cost_unknown');
  end if;
  cost := -private.released_cost(sender.quantity, sender.cost, -minor);
  if opened <> 0 then
    cost := cost - private.convert_amount(
      opened, (private.quote_for(entry, sender.unit)).rate, sender.unit, entry.base_unit);
  end if;
  entry := private.add_posting(entry, 1, -minor, -cost, null, 'carryover');
  entry := private.add_posting(entry, 2, minor, cost, null, 'carryover');
  if not receiver.opening_known then
    return private.mark_unmeasured(entry, 2);
  end if;
  adjustment := private.released_cost(receiver.quantity, receiver.cost, minor)
    + private.divide_rounded(cost * private.opened_by(receiver.quantity, minor), minor) - cost;
  if adjustment <> 0 then
    entry := private.add_posting(entry, 2, 0, adjustment, null, null);
    entry := private.add_difference(entry, -adjustment, receiver.unit = 'CLF');
  end if;
  return entry;
end
$$;

create function private.build_transfer(entry private.built_entry, operation private.operation)
returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  sender private.account_state := entry.accounts[1];
  receiver private.account_state := entry.accounts[2];
  charge numeric := coalesce((operation.fee).minor, 0);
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
  elsif sender.unit = receiver.unit and (operation.amount).minor <> (operation.amount_in).minor then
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
  -- En el pago en pesos de una deuda en UF, los UF deben ser los más cercanos a los pesos pagados, aunque ambos importes
  -- ya coincidan en pesos. Cualquier otra diferencia puede ser un interés, una comisión o un pago incompleto.
  if operation.type = 'debt_payment' and sender.unit = entry.base_unit and receiver.unit = 'CLF' then
    if private.is_nearest(
      (operation.amount_in).minor, receiver.unit, (operation.amount).minor, sender.unit,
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

/* Gasto propio, vigente y anterior, al que se puede vincular una devolución. */
create function private.refund_target(owner uuid, expense uuid, before integer) returns void
language plpgsql stable set search_path = ''
as $$
declare
  original public.journal_entries;
begin
  select * into original from public.journal_entries candidate
  where candidate.id = expense and candidate.owner_id = owner and candidate.number < before;
  if not found then
    perform private.fail('not_found', 'related_entry');
  elsif original.kind <> 'expense' or exists (
    select from public.journal_entries reversal where reversal.reverses_id = original.id and reversal.number < before
  ) then
    perform private.fail('invalid_input', 'refund_of');
  end if;
end
$$;

/*
 * Reduce el gasto por el valor histórico de la porción respaldada, acumulado sobre todo lo devuelto: las parciales suman
 * exactamente el gasto. Lo que difiere de lo liquidado es diferencia de cambio o reajuste de UF.
 */
create function private.build_refund(
  entry private.built_entry, operation private.operation, owner uuid, before integer
) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  spent record;
  refunded record;
  credit numeric;
  received numeric;
  official numeric;
begin
  perform private.refund_target(owner, operation.related_entry_id, before);
  select * into spent from private.movement_of(operation.related_entry_id);
  select * into refunded from private.refunded_of(operation.related_entry_id, before);
  if operation.portion is null then
    perform private.fail('review_required', 'refund_evidence_missing');
  elsif (operation.portion).unit <> spent.unit then
    perform private.fail('unit_mismatch', 'historical_portion');
  end if;
  entry := private.move(entry, 1, (operation.amount).minor);
  received := entry.value;
  if refunded.amount + (operation.portion).minor > spent.amount then
    perform private.fail('invalid_input', 'refund_exceeds_expense');
  end if;
  credit := greatest(0, private.divide_rounded(
    spent.ordinary * (refunded.amount + (operation.portion).minor), spent.amount) - refunded.book);
  entry := private.add_nominal(entry, 'expense', -credit);
  if ((operation.amount).unit = spent.unit and (operation.amount).minor <> (operation.portion).minor)
    or (spent.unit = entry.base_unit and (operation.amount).unit = entry.base_unit and credit <> received) then
    perform private.fail('review_required', 'refund_settlement_difference');
  end if;
  if spent.unit <> 'CLF' then
    -- Una compra en pesos devuelta en UF no tiene cambio de moneda: la diferencia sería un cargo o un descuento.
    if (operation.amount).unit = 'CLF' and spent.unit = entry.base_unit and credit <> received then
      perform private.fail('review_required', 'uf_settlement_difference');
    end if;
    return private.add_difference(entry, credit - received, false);
  end if;
  official := private.in_range(private.convert_amount(
    (operation.portion).minor, (private.quote_for(entry, 'CLF')).rate, 'CLF', entry.base_unit));
  if (operation.amount).unit = entry.base_unit and official <> received then
    perform private.fail('review_required', 'uf_settlement_difference');
  end if;
  entry := private.add_difference(entry, credit - official, true);
  return private.add_difference(entry, official - received, false);
end
$$;

/* Cada saldo resultante cabe en `Money`. Si la apertura se conoce, su costo no contradice la cantidad. */
create function private.check_positions(entry private.built_entry) returns void
language plpgsql stable set search_path = ''
as $$
declare
  account private.account_state;
begin
  foreach account in array entry.accounts loop
    perform private.in_range(account.quantity), private.in_range(account.cost);
    if account.opening_known and account.cost <> 0 and sign(account.cost) <> sign(account.quantity) then
      perform private.fail('invalid_input', 'cost_sign');
    end if;
  end loop;
end
$$;

create function private.new_entry(base_unit text, occurred_on date, quotes private.quote[], verifying boolean)
returns private.built_entry
language sql immutable set search_path = ''
as $$
  select row(base_unit, occurred_on, verifying, quotes, '{}', '{}', '{}', '{}', '{}', '{}', 0)::private.built_entry
$$;

/* Espejo de `buildOperation`. */
create function private.build_operation(
  owner uuid, base_unit text, operation private.operation, occurred_on date, before integer, verifying boolean
) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  entry private.built_entry := private.new_entry(base_unit, occurred_on, operation.quotes, verifying);
begin
  entry.accounts := array[private.load_account(owner, operation.account_id, before, verifying)];
  if operation.to_account_id is not null then
    entry.accounts := entry.accounts || private.load_account(owner, operation.to_account_id, before, verifying);
    entry := private.build_transfer(entry, operation);
  elsif (operation.amount).unit <> entry.accounts[1].unit then
    perform private.fail('unit_mismatch');
  elsif operation.type = 'refund' then
    entry := private.build_refund(entry, operation, owner, before);
  else
    entry := private.move(
      entry, 1, case operation.type when 'expense' then -(operation.amount).minor else (operation.amount).minor end);
    entry := private.add_nominal(entry, operation.type, -entry.value);
  end if;
  perform private.check_positions(entry);
  return entry;
end
$$;

/* Espejo de `buildOpening`. `amount` ya tiene signo contable. */
create function private.build_opening(
  account private.account_state, base_unit text, opened_on date, amount private.money, fx private.quote,
  verifying boolean
) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  entry private.built_entry := private.new_entry(
    base_unit, opened_on, case when fx is null then '{}' else array[fx] end, verifying);
begin
  if amount.unit <> account.unit then
    perform private.fail('unit_mismatch', 'opening');
  elsif amount.minor = 0 or (account.unit = base_unit and fx is not null) then
    perform private.fail('invalid_input', 'opening');
  end if;
  entry.accounts := array[account];
  entry := private.move(entry, 1, amount.minor);
  return private.add_nominal(entry, 'opening_balance', -entry.value);
end
$$;

/*
 * Espejo de `buildReversal`: inverso exacto, sin volver a valorizar. Solo agrega el cierre del costo que quede en una
 * cuenta sin saldo.
 */
create function private.build_reversal(
  owner uuid, base_unit text, original public.journal_entries, reversed_on date, before integer, verifying boolean
) returns private.built_entry
language plpgsql stable set search_path = ''
as $$
declare
  entry private.built_entry := private.new_entry(base_unit, reversed_on, '{}', verifying);
  account private.account_state;
  target uuid;
  moved record;
begin
  if exists (
    select from public.journal_entries reversal where reversal.reverses_id = original.id and reversal.number < before
  ) then
    perform private.fail('already_reversed');
  elsif original.kind = 'reversal' then
    perform private.fail('not_reversible', 'reversal');
  elsif (select refunded.amount from private.refunded_of(original.id, before) refunded) > 0 then
    perform private.fail('not_reversible', 'active_refunds');
  end if;
  entry.unmeasured_fx := original.unmeasured_fx;
  entry.unmeasured_uf := original.unmeasured_uf;
  select array_agg(row(
    case when nominal.system_role is null then posting.account_id end, nominal.system_role, posting.unit,
    -posting.amount, -posting.book_amount,
    case when posting.fx_rate is not null then row(
      posting.unit, original.book_unit, posting.fx_rate, posting.fx_date, posting.fx_source, posting.fx_reference,
      posting.fx_provider)::private.quote end,
    posting.valuation
  )::private.posting_row order by posting.position) into entry.movements
  from public.postings posting join public.accounts nominal on nominal.id = posting.account_id
  where posting.entry_id = original.id;

  for target in
    select row_item.account_id from unnest(entry.movements) with ordinality
      row_item (account_id, system_role, unit, amount, book_amount, fx, valuation, ordinal)
    where row_item.account_id is not null group by row_item.account_id order by min(row_item.ordinal)
  loop
    account := private.load_account(owner, target, before, verifying);
    select sum(row_item.amount) as amount, sum(row_item.book_amount) as book into moved
    from unnest(entry.movements) row_item where row_item.account_id = target;
    account.quantity := private.in_range(account.quantity + moved.amount);
    account.cost := private.in_range(account.cost + moved.book);
    entry.accounts := entry.accounts || account;
    if account.unit = base_unit or not account.opening_known or account.cost = 0 then
      continue;
    elsif account.quantity = 0 then
      entry := private.add_difference(entry, account.cost, account.unit = 'CLF');
      entry := private.add_posting(entry, cardinality(entry.accounts), 0, -account.cost, null, null);
    elsif sign(account.quantity) <> sign(account.cost) then
      perform private.fail('not_reversible', 'cost_sign');
    end if;
  end loop;
  return entry;
end
$$;

/* Partidas en el orden y la forma del contrato. */
create function private.postings_json(entry private.built_entry) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_agg(jsonb_build_object(
    'account', case when item.account_id is null then jsonb_build_object('kind', 'system', 'role', item.system_role)
      else jsonb_build_object('kind', 'account', 'id', item.account_id) end,
    'amount', private.money_json(item.unit, item.amount),
    'bookAmount', private.money_json(entry.base_unit, item.book_amount),
    'fx', private.quote_json(item.fx)
  ) || case when item.valuation is null then '{}' else jsonb_build_object('valuation', item.valuation) end
  order by item.ordinal)
  from unnest(entry.movements || entry.adjustments || entry.differences) with ordinality
    item (account_id, system_role, unit, amount, book_amount, fx, valuation, ordinal)
$$;
