-- Pagos de una tarjeta contabilizados el día del cierre: la fecha no dice si el estado de cuenta ya los descontaba, así que
-- responde la persona. No cambia asientos ni deuda.

/* -------------------------------------------------- Común a los comandos de aquí en adelante */

/*
 * Lo guardado tiene que reproducir lo pedido, letra por letra: es lo que después permite recalcular la huella del comando.
 * También rechaza claves de más y otras escrituras del mismo valor.
 */
create function private.require_same(requested jsonb, saved jsonb) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if requested::text is distinct from saved::text then
    perform private.fail('invalid_input', 'noncanonical');
  end if;
end
$$;

/* Tabla de la que el propietario lee lo suyo y los comandos solo agregan. */
create function private.protect_history(item regclass) returns void
language plpgsql set search_path = ''
as $$
begin
  execute format(
    'create trigger append_only before update or delete or truncate on %s
       for each statement execute function private.reject_change()', item);
  execute format('alter table %s enable row level security', item);
  execute format('revoke all on %s from public, anon, authenticated, service_role', item);
  execute format(
    'create policy owner_select on %s for select to authenticated, saldo_ledger
       using (owner_id = (select private.current_owner()))', item);
  execute format(
    'create policy ledger_insert on %s for insert to saldo_ledger
       with check (owner_id = (select private.current_owner()))', item);
  execute format('grant select on %s to authenticated, saldo_ledger', item);
  execute format('grant insert on %s to saldo_ledger', item);
end
$$;

/* Publica un comando de `private` como RPC. Corre como `saldo_ledger`, que no puede crear funciones por su cuenta. */
create function private.publish_command(command text) returns void
language plpgsql set search_path = ''
as $$
begin
  execute format('grant execute on function private.%I(jsonb) to authenticated', command);
  execute 'grant create on schema private to saldo_ledger';
  execute format('alter function private.%I(jsonb) owner to saldo_ledger', command);
  execute 'revoke create on schema private from saldo_ledger';
  execute format(
    'create function public.%1$I(request jsonb) returns jsonb language sql set search_path = ''''
       as $body$ select private.%1$I(request) $body$', command);
  execute format('grant execute on function public.%I(jsonb) to authenticated', command);
end
$$;

/* -------------------------------------------------- Respuestas */

alter table public.card_statements add unique (id, owner_id);

-- Rige la última respuesta, mientras el total del estado de cuenta sea el mismo; null la retira.
create table public.closing_payment_answers (
  command_id   uuid primary key,
  owner_id     uuid not null references public.owners,
  entry_id     uuid not null,
  version      integer not null check (version > 0),
  answer       text check (answer in ('included', 'excluded')),
  -- Versión del estado de cuenta que regía al responder.
  statement_id uuid not null,
  recorded_at  timestamptz not null default clock_timestamp(),
  unique (entry_id, version),
  foreign key (command_id, owner_id) references private.commands (id, owner_id),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id),
  foreign key (statement_id, owner_id) references public.card_statements (id, owner_id)
);
create index closing_payment_answers_owner on public.closing_payment_answers (owner_id);
create index closing_payment_answers_statement on public.closing_payment_answers (statement_id, owner_id);
select private.protect_history('public.closing_payment_answers');

/* Versiones del estado de cuenta que cerró el día en que se contabilizó este pago a la tarjeta. */
create function private.closing_statements(entry public.journal_entries) returns setof public.card_statements
language sql stable set search_path = ''
as $$
  select statement.* from public.card_statements statement
  where entry.kind = 'debt_payment' and statement.account_id::text = entry.intent ->> 'toAccountId'
    and statement.closing_on = entry.posted_on
$$;

create function private.answer_content(saved public.closing_payment_answers) returns jsonb
language sql immutable set search_path = ''
as $$ select jsonb_build_object('entryId', saved.entry_id, 'answer', saved.answer) $$;

create function private.answer_closing_payment(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  context private.command_context;
  entry public.journal_entries;
  reported uuid;
  saved public.closing_payment_answers;
  response jsonb;
begin
  perform private.require_keys(request, 'idempotency', 'entryId', 'answer');
  context := private.begin_command(request -> 'idempotency', 'answer_closing_payment', request - 'idempotency');
  if context.replay is not null then
    return context.replay;
  end if;
  select * into entry from public.journal_entries owned
  where owned.id = private.read_uuid(request -> 'entryId') and owned.owner_id = context.owner_id;
  if not found then
    perform private.fail('not_found', 'entry');
  elsif exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id) then
    perform private.fail('already_reversed');
  end if;
  select statement.id into reported from private.closing_statements(entry) statement order by statement.version desc limit 1;
  if not found then
    perform private.fail('invalid_input', 'not_a_closing_payment');
  end if;

  response := private.record_command(context, entry.id, jsonb_build_object('entryId', entry.id));
  insert into public.closing_payment_answers (command_id, owner_id, entry_id, version, answer, statement_id)
  values (
    context.command_id, context.owner_id, entry.id,
    (select coalesce(max(previous.version), 0) + 1 from public.closing_payment_answers previous
      where previous.entry_id = entry.id),
    request ->> 'answer', reported
  ) returning * into saved;
  perform private.require_same(request - 'idempotency', private.answer_content(saved));
  return response;
exception
  when unique_violation then raise;
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/*
 * Igual que antes, más los pagos del día del cierre: siguen dentro de `quantityAtClosing` y fuera de `payments`. La respuesta
 * vale mientras el total facturado sea el mismo que había al darla; si no, hay que volver a preguntar.
 */
create or replace function private.since_closing(card uuid, closing_on date) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'quantityAtClosing', private.money_json(
      account.unit, coalesce(sum(posting.amount) filter (where entry.posted_on <= since_closing.closing_on), 0)),
    'payments', private.money_json(
      account.unit, coalesce(sum(posting.amount) filter (where paid and entry.posted_on > since_closing.closing_on), 0)),
    'onClosing', coalesce(jsonb_agg(jsonb_build_object(
      'entryId', entry.id, 'amount', private.money_json(account.unit, posting.amount),
      'answer', (
        select case when reported.total = (
          select seen.total from public.card_statements seen where seen.id = given.statement_id
        ) then given.answer end
        from public.closing_payment_answers given where given.entry_id = entry.id
        order by given.version desc limit 1)
    ) order by entry.number) filter (
      -- Con diferencia de cambio, el asiento trae además un ajuste de costo sin cantidad.
      where paid and entry.posted_on = since_closing.closing_on and posting.amount <> 0), '[]')
  )
  from public.accounts account
  left join public.postings posting on posting.account_id = account.id
  left join public.journal_entries entry on entry.id = posting.entry_id
  left join lateral (
    select statement.total from public.card_statements statement
    where statement.account_id = card and statement.closing_on = since_closing.closing_on
    order by statement.version desc limit 1
  ) reported on true
  cross join lateral (
    select entry.kind = 'debt_payment' and not exists (
      select from public.journal_entries reversal where reversal.reverses_id = entry.id) as paid
  ) payment
  where account.id = card
  group by account.unit
$$;

/* Cada respuesta reproduce su comando y se dio sobre el estado de cuenta que cerró ese día, en una versión nunca anterior. */
create function private.verify_closing_payments() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if exists (
    select from (
      select answered.command_id, row_number() over history as expected,
        seen.version < lag(seen.version) over history as went_back
      from public.closing_payment_answers answered
      join public.card_statements seen on seen.id = answered.statement_id
      window history as (partition by answered.entry_id order by answered.version)
    ) numbered
    join public.closing_payment_answers saved on saved.command_id = numbered.command_id
    join public.journal_entries entry on entry.id = saved.entry_id
    join private.commands command on command.id = saved.command_id
    where saved.version <> numbered.expected or numbered.went_back
      or saved.statement_id not in (select statement.id from private.closing_statements(entry) statement)
      or command.name <> 'answer_closing_payment'
      or command.response <> jsonb_build_object('outcome', 'created', 'entryId', saved.entry_id)
      or command.content_hash <> private.content_hash('answer_closing_payment', private.answer_content(saved))
  ) then
    raise exception using errcode = 'data_corrupted', message = 'una respuesta sobre un pago no corresponde a su comando';
  end if;
end
$$;

create or replace function private.command_has_result(command private.commands) returns boolean
language sql stable set search_path = ''
as $$
  select case command.name
    when 'classify_entry' then exists (select from public.classifications c where c.command_id = command.id)
    when 'open_account' then exists (select from public.accounts a where a.command_id = command.id)
    when 'record_opening' then exists (select from public.journal_entries e where e.command_id = command.id)
      or exists (select from public.opening_declarations d where d.command_id = command.id)
    when 'close_account' then exists (
      select from public.accounts a
      where a.id::text = command.response ->> 'accountId' and a.owner_id = command.owner_id and a.closed_on is not null)
    when 'set_card_terms' then exists (select from public.card_terms t where t.command_id = command.id)
    when 'record_statement' then exists (select from public.card_statements s where s.command_id = command.id)
    when 'set_installment_plan' then exists (select from public.installment_plans p where p.command_id = command.id)
    when 'answer_closing_payment' then exists (
      select from public.closing_payment_answers a where a.command_id = command.id)
    else exists (select from public.journal_entries e where e.command_id = command.id)
  end
$$;

-- `verify_ledger` pasa a ser la lista de comprobaciones. Un módulo nuevo agrega la suya aquí y amplía `command_has_result`.
alter function private.verify_ledger() rename to verify_entries;

/* Recalcula toda la historia. Falla si algo guardado no corresponde al comando que lo creó. */
create function private.verify_ledger() returns void
language plpgsql stable set search_path = ''
as $$
begin
  perform private.verify_entries();
  perform private.verify_closing_payments();
end
$$;

grant execute on function
  private.require_same(jsonb, jsonb), private.closing_statements(public.journal_entries),
  private.answer_content(public.closing_payment_answers)
to saldo_ledger;

select private.publish_command('answer_closing_payment');
