-- Validación de importes de tarjetas y de la fecha de cierre de una cuenta.

/* Importe no negativo en la unidad de la tarjeta, o null si no se conoce. Se admite una sola escritura, la de `money_json`. */
create or replace function private.read_card_amount(value jsonb, unit text) returns bigint
language plpgsql stable set search_path = ''
as $$
declare
  amount private.money;
begin
  if value = 'null' then
    return null;
  end if;
  amount := private.read_money(value);
  if amount.unit <> unit then
    perform private.fail('unit_mismatch');
  elsif amount.minor < 0 or value::text <> private.money_json(amount.unit, amount.minor)::text then
    perform private.fail('invalid_input', 'card_amount');
  end if;
  return amount.minor;
end
$$;

/* El cierre es definitivo, así que tampoco admite una fecha que todavía no llega. */
create or replace function private.guard_account() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- `class` es una columna generada: en un trigger BEFORE todavía no tiene valor.
  if (to_jsonb(new) - array['name', 'institution', 'closed_on', 'class'])
    <> (to_jsonb(old) - array['name', 'institution', 'closed_on', 'class']) then
    raise exception using errcode = 'restrict_violation', message = 'la identidad de una cuenta es inmutable';
  elsif old.closed_on is not null and new.closed_on is distinct from old.closed_on then
    raise exception using errcode = 'restrict_violation', message = 'el cierre de una cuenta es definitivo';
  elsif old.closed_on is null and new.closed_on > (now() at time zone 'America/Santiago')::date then
    perform private.fail('invalid_input', 'closed_on');
  end if;
  return new;
end
$$;
