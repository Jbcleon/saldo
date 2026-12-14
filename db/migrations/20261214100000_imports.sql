-- Recepción de documentos y avisos externos, y qué decidió la persona sobre cada registro. Nada de aquí escribe asientos.
-- Lo recibido es un dato no confiable: se valida entero antes de guardarlo y nunca se interpreta como instrucción.

/* -------------------------------------------------- Conexiones */

-- Una por propietario, canal y proveedor. Las que existían no tienen proveedor.
alter table public.connections
  add column provider text check (char_length(provider) <= 40 and provider ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  add unique (owner_id, source, provider);
create policy ledger_insert on public.connections for insert to saldo_ledger
  with check (owner_id = (select private.current_owner()));
grant insert (owner_id, source, label, provider) on public.connections to saldo_ledger;

/* -------------------------------------------------- Tablas */

-- Un documento o un mensaje. Si después se importa una parte que se había dejado fuera, es otro lote con el mismo documento.
-- `sections` son las cuentas de la fuente que entraron y `known`, los registros que traía y ya existían. `content_hash`
-- cubre lo guardado.
create table public.import_batches (
  id              uuid primary key,
  owner_id        uuid not null references public.owners,
  number          integer not null check (number > 0),
  connection_id   uuid not null,
  source          text not null,
  institution_id  text not null check (
    char_length(institution_id) <= 40 and institution_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  source_id       text not null check (
    char_length(source_id) <= 80 and source_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$'),
  adapter_version integer not null check (adapter_version > 0),
  document_key    text not null check (char_length(document_key) between 1 and 100),
  name            private.label not null,
  issued_on       date,
  sections        jsonb not null,
  notices         jsonb not null,
  known           integer not null check (known >= 0),
  content_hash    bytea not null check (octet_length(content_hash) = 32),
  recorded_at     timestamptz not null default clock_timestamp(),
  unique (owner_id, number),
  unique (id, owner_id, connection_id),
  foreign key (owner_id, connection_id, source) references public.connections (owner_id, id, source)
);
create index import_batches_document on public.import_batches (connection_id, document_key, source_id, adapter_version);
create index import_batches_connection on public.import_batches (owner_id, connection_id, source);

-- `account_id` es la cuenta que tenía al recibirlo; rige la última asignada en `import_decisions`.
create table public.import_records (
  id            uuid primary key,
  owner_id      uuid not null references public.owners,
  batch_id      uuid not null,
  connection_id uuid not null,
  position      integer not null check (position > 0),
  key           text not null check (char_length(key) between 1 and 200),
  ref           text check (ref ~ '^[A-Za-z0-9*-]{1,8}$'),
  unit          text not null references public.units,
  products      text[] not null check (
    cardinality(products) > 0 and products <@ array[
      'checking', 'demand', 'cash', 'savings', 'investment', 'physical_asset', 'loan_granted', 'credit_card',
      'personal_loan', 'consumer_loan', 'mortgage']),
  account_id    uuid,
  content       jsonb not null,
  unique (id, owner_id),
  unique (batch_id, position),
  unique (connection_id, key),
  foreign key (batch_id, owner_id, connection_id) references public.import_batches (id, owner_id, connection_id),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index import_records_owner on public.import_records (owner_id);
create index import_records_account on public.import_records (account_id, owner_id, unit);

-- Historial de decisiones. `assign` fija la cuenta; las demás, la situación.
create table public.import_decisions (
  record_id   uuid not null,
  owner_id    uuid not null references public.owners,
  version     integer not null check (version > 0),
  action      text not null check (action in ('assign', 'link', 'dismiss', 'reopen')),
  account_id  uuid,
  entry_id    uuid,
  note        private.label,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (record_id, version),
  check ((action = 'assign') = (account_id is not null)),
  check ((action = 'link') = (entry_id is not null)),
  check (note is null or action = 'dismiss'),
  foreign key (record_id, owner_id) references public.import_records (id, owner_id),
  foreign key (account_id, owner_id) references public.accounts (id, owner_id),
  foreign key (entry_id, owner_id) references public.journal_entries (id, owner_id)
);
create index import_decisions_owner on public.import_decisions (owner_id);
create index import_decisions_account on public.import_decisions (account_id, owner_id);
create index import_decisions_entry on public.import_decisions (entry_id, owner_id);

-- A qué cuenta corresponde una identificación de la fuente. Rige la última versión.
create table public.source_links (
  owner_id       uuid not null references public.owners,
  institution_id text not null check (
    char_length(institution_id) <= 40 and institution_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  ref            text not null check (ref ~ '^[A-Za-z0-9*-]{1,8}$'),
  unit           text not null,
  version        integer not null check (version > 0),
  account_id     uuid not null,
  recorded_at    timestamptz not null default clock_timestamp(),
  primary key (owner_id, institution_id, ref, unit, version),
  foreign key (account_id, owner_id, unit) references public.accounts (id, owner_id, unit)
);
create index source_links_account on public.source_links (account_id, owner_id, unit);

select private.protect_history(item) from unnest(array[
  'public.import_batches', 'public.import_records', 'public.import_decisions', 'public.source_links'
]::regclass[]) item;

/* -------------------------------------------------- Situación de un registro */

/*
 * Lo que nace de un registro usa la clave `importado:<registro>`. Si ese asiento se revierte o su revisión se descarta, esa
 * clave ya está usada y el siguiente intento agrega su número: `importado:<registro>:2`. Los pasos que acompañan a un
 * movimiento llevan un sufijo con letras y no identifican a ningún registro.
 */
create function private.imported_record(reference text) returns uuid
language sql immutable set search_path = ''
as $$
  select substring(
    reference from '^importado:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?::(?:[2-9]|[1-9][0-9]{1,5}))?$')::uuid
$$;

create function private.imported_attempt(reference text) returns integer
language sql immutable set search_path = ''
as $$ select coalesce(nullif(substring(reference from 48), '')::integer, 1) $$;

create index commands_imported on private.commands (private.imported_record(reference))
  where private.imported_record(reference) is not null;

/*
 * Situación de los registros de un propietario, o de uno solo. `confirmed` se deduce del asiento vigente o del estado de
 * cuenta que nació de él; un vínculo con un asiento revertido deja de valer. `attempt` es el intento con que se confirmaría.
 */
create function private.record_states(owner uuid, targets uuid[] default null) returns table (
  record_id uuid, account_id uuid, state text, entry_id uuid, review_id uuid, attempt integer
)
language plpgsql stable set search_path = '' set plan_cache_mode = force_custom_plan
as $$
begin
  return query
  with chosen as (
    select record.id, record.account_id, record.connection_id from public.import_records record
    where record.owner_id = owner and (targets is null or record.id = any (targets))
  ), born as (
    select chosen.id, entry.id as entry_id, statement.id as statement_id, reversal.id is not null as reversed
    from chosen
    join private.commands command on private.imported_record(command.reference) = chosen.id
      and command.owner_id = owner and command.connection_id = chosen.connection_id
      and command.name in ('post_journal_entry', 'record_statement')
    left join public.journal_entries entry on entry.command_id = command.id
    left join public.journal_entries reversal on reversal.reverses_id = entry.id
    left join public.card_statements statement on statement.command_id = command.id
  ), outcome as (
    select born.id, (array_agg(born.entry_id) filter (where not born.reversed))[1] as entry_id,
      bool_or(born.statement_id is not null) as has_statement, count(*) filter (where born.reversed) as reversed
    from born group by born.id
  ), queued as (
    select chosen.id, count(dismissal.review_id) as dismissed,
      (array_agg(review.id) filter (where dismissal.review_id is null and done.id is null))[1] as waiting
    from chosen
    join public.reviews review on private.imported_record(review.reference) = chosen.id
      and review.owner_id = owner and review.connection_id = chosen.connection_id
    left join public.review_dismissals dismissal on dismissal.review_id = review.id
    left join private.commands done on done.owner_id = owner and done.source = review.source
      and done.connection_id = review.connection_id and done.reference = review.reference
    group by chosen.id
  ), resolved as (
    select distinct on (decision.record_id) decision.record_id, decision.action, case
      when not exists (select from public.journal_entries reversal where reversal.reverses_id = decision.entry_id)
      then decision.entry_id end as entry_id
    from public.import_decisions decision
    where decision.owner_id = owner and decision.action <> 'assign' and (targets is null or decision.record_id = any (targets))
    order by decision.record_id, decision.version desc
  ), assigned as (
    select distinct on (decision.record_id) decision.record_id, decision.account_id from public.import_decisions decision
    where decision.owner_id = owner and decision.action = 'assign' and (targets is null or decision.record_id = any (targets))
    order by decision.record_id, decision.version desc
  )
  select chosen.id, coalesce(assigned.account_id, chosen.account_id),
    case
      when outcome.entry_id is not null or outcome.has_statement then 'confirmed'
      when resolved.entry_id is not null then 'linked'
      when resolved.action = 'dismiss' then 'dismissed'
      else 'pending'
    end,
    coalesce(outcome.entry_id, resolved.entry_id), queued.waiting,
    (1 + coalesce(outcome.reversed, 0) + coalesce(queued.dismissed, 0))::integer
  from chosen
  left join outcome on outcome.id = chosen.id
  left join queued on queued.id = chosen.id
  left join resolved on resolved.record_id = chosen.id
  left join assigned on assigned.record_id = chosen.id;
end
$$;

/* La misma situación para quien tiene la sesión. Es `security definer` porque la app no lee las claves de los comandos. */
create function private.import_states(targets uuid[] default null) returns table (
  record_id uuid, account_id uuid, state text, entry_id uuid, review_id uuid, attempt integer
)
language sql stable security definer set search_path = ''
as $$ select * from private.record_states((select private.current_owner()), targets) $$;

/*
 * Registros que respaldan un asiento: el que lo originó y los que se vincularon después. `born` también reconoce al que lo
 * originó si el asiento ya se revirtió, aunque entonces dejó de respaldarlo. Es `security definer` por las claves.
 */
create function private.entry_records(entries uuid[]) returns table (
  entry_id uuid, record_id uuid, account_id uuid, state text, born boolean
)
language sql stable security definer set search_path = ''
as $$
  with owner as materialized (select private.current_owner() as id), written as materialized (
    select entry.id, command.reference
    from owner join public.journal_entries entry on entry.owner_id = owner.id and entry.id = any (entries)
    join private.commands command on command.id = entry.command_id
    where command.source <> 'manual' and entry.kind <> 'reversal'
  ), candidate as (
    select written.id as entry_id, private.imported_record(written.reference) as record_id, true as born from written
    where private.imported_record(written.reference) is not null
    union
    select decision.entry_id, decision.record_id, false
    from owner join public.import_decisions decision on decision.owner_id = owner.id and decision.entry_id = any (entries)
  )
  select candidate.entry_id, candidate.record_id, states.account_id,
    case when states.entry_id = candidate.entry_id and (states.state = 'confirmed') = candidate.born then states.state end,
    candidate.born
  from private.record_states(
    (select owner.id from owner), array(select candidate.record_id from candidate)) states
  join candidate on candidate.record_id = states.record_id
$$;

/*
 * La clave de un registro solo vale en su intento vigente, desde su conexión y si nadie lo vinculó ni lo descartó. Lo que
 * nace de él es de su mismo tipo, toca su cuenta y no es anterior a la apertura de ninguna de las suyas. Se comprueba antes de buscar una repetición: si no, confirmar de nuevo
 * algo revertido respondería con el asiento que ya no rige. Los comandos del propietario van en serie, así que confirmar y
 * vincular a la vez nunca cuenta dos veces un hecho.
 */
create function private.check_import(context private.command_context, content jsonb) returns void
language plpgsql stable set search_path = ''
as $$
declare
  target uuid := private.imported_record(context.reference);
  operation jsonb := coalesce(content -> 'intent', content);
  current record;
begin
  if target is null or context.source = 'manual' then
    return;
  end if;
  select states.*, record.content ->> 'type' as type into current
  from private.record_states(context.owner_id, array[target]) states
  join public.import_records record on record.id = states.record_id and record.connection_id = context.connection_id;
  if current.state in ('pending', 'confirmed') is not true
    or current.attempt <> private.imported_attempt(context.reference) then
    perform private.fail('already_resolved', 'record');
  elsif (current.type = 'statement') <> (context.name = 'record_statement')
    or context.name not in ('post_journal_entry', 'enqueue_review', 'record_statement') then
    perform private.fail('invalid_input', 'record');
  elsif (current.account_id::text in (
    operation ->> 'accountId', operation ->> 'fromAccountId', operation ->> 'toAccountId')) is not true then
    perform private.fail('invalid_input', 'account');
  -- El saldo inicial ya incluye lo anterior: registrarlo desde un documento lo contaría dos veces, en cualquiera de ellas.
  elsif exists (
    select from public.accounts account
    where account.owner_id = context.owner_id and account.opened_on > (content ->> 'postedOn')::date
      and account.id::text in (operation ->> 'accountId', operation ->> 'fromAccountId', operation ->> 'toAccountId')
  ) then
    perform private.fail('invalid_input', 'before_opening');
  end if;
end
$$;

/*
 * Identifica al propietario por la sesión y serializa sus comandos. `content` es solo lo que se pide: no incluye los
 * saldos leídos ni lo que se deriva de ellos, que cambian entre un intento y otro.
 */
create or replace function private.open_command(key jsonb, command text, content jsonb) returns private.command_context
language plpgsql set search_path = ''
as $$
declare
  context private.command_context;
begin
  context.owner_id := private.current_owner();
  if context.owner_id is null then
    perform private.fail('unauthenticated');
  end if;
  -- Con una instantánea anterior al bloqueo, las comprobaciones verían datos viejos.
  if current_setting('transaction_isolation') <> 'read committed' then
    perform private.fail('unavailable', 'isolation');
  end if;

  perform private.require_keys(key, 'source', 'connectionId', 'reference');
  context.name := command;
  context.source := private.read_text(key -> 'source', '^(manual|file|email|shortcut|api)$');
  context.reference := private.read_text(key -> 'reference', '^.{1,200}$');
  if key -> 'connectionId' <> 'null' then
    context.connection_id := private.read_uuid(key -> 'connectionId');
  elsif context.source <> 'manual' then
    perform private.fail('invalid_input', 'connection_required');
  end if;
  context.content_hash := private.content_hash(command, content);

  perform pg_advisory_xact_lock(hashtextextended(context.owner_id::text, 0));

  perform private.check_import(context, content);
  select owner.base_unit into context.base_unit from public.owners owner where owner.id = context.owner_id;
  return context;
end
$$;

/* -------------------------------------------------- Recibir */

/* La conexión de ese canal y proveedor. La crea la primera vez; una revocada no recibe nada. */
create function private.import_connection(owner uuid, ref jsonb) returns public.connections
language plpgsql set search_path = ''
as $$
declare
  channel text;
  wanted text;
  result public.connections;
begin
  perform private.require_keys(ref, 'channel', 'provider');
  channel := private.read_text(ref -> 'channel', '^(file|email|api)$');
  wanted := private.read_text(ref -> 'provider', '^[a-z][a-z0-9]*(-[a-z0-9]+)*$');
  select * into result from public.connections known
  where known.owner_id = owner and known.source = channel and known.provider = wanted;
  if not found then
    insert into public.connections (owner_id, source, label, provider) values (owner, channel, wanted, wanted)
    returning * into result;
  elsif result.revoked_at is not null then
    perform private.fail('not_found', 'connection');
  end if;
  return result;
end
$$;

/* Cuenta propia, abierta y en esa unidad. */
create function private.importable_account(owner uuid, account uuid, unit text) returns public.accounts
language plpgsql stable set search_path = ''
as $$
declare
  result public.accounts := private.owned_account(owner, account);
begin
  if result.unit <> unit then
    perform private.fail('unit_mismatch', 'account');
  elsif result.closed_on is not null then
    perform private.fail('account_closed');
  end if;
  return result;
end
$$;

create function private.current_links(owner uuid) returns setof public.source_links
language sql stable set search_path = ''
as $$
  select distinct on (link.institution_id, link.ref, link.unit) link.* from public.source_links link
  where link.owner_id = owner
  order by link.institution_id, link.ref, link.unit, link.version desc
$$;

create function private.save_link(owner uuid, institution text, source_ref text, account public.accounts) returns void
language sql set search_path = ''
as $$
  insert into public.source_links (owner_id, institution_id, ref, unit, version, account_id)
  select owner, institution, source_ref, account.unit, coalesce(max(link.version), 0) + 1, account.id
  from public.source_links link
  where link.owner_id = owner and link.institution_id = institution and link.ref = source_ref and link.unit = account.unit
  having (array_agg(link.account_id order by link.version desc))[1] is distinct from account.id
$$;

/* Rechaza lo que no cumpla el contrato: después se lee tal como llegó. */
create function private.check_import_content(content jsonb, unit text) returns void
language plpgsql stable set search_path = ''
as $$
declare
  type text := private.read_text(content -> 'type', '^(movement|statement)$');
  item jsonb := content -> type;
  part jsonb;
  total bigint;
begin
  perform private.require_keys(content, 'type', type);
  if type = 'statement' then
    perform private.require_keys(item, 'closingOn', 'dueOn', 'total', 'minimum');
    total := private.read_card_amount(item -> 'total', unit);
    if total is null or private.read_date(item -> 'closingOn') >= private.read_date(item -> 'dueOn')
      or private.read_card_amount(item -> 'minimum', unit) > total then
      perform private.fail('invalid_input', 'statement');
    end if;
    return;
  end if;

  perform private.require_keys(
    item, 'externalId', 'occurredOn', 'postedOn', 'direction', 'amount', 'original', 'description', 'nature',
    'installment', 'locator');
  perform private.read_label(item -> 'description'), private.read_text(item -> 'locator', '^.{1,60}$'),
    private.read_text(item -> 'direction', '^(in|out)$'),
    private.read_text(item -> 'nature',
      '^(purchase|withdrawal|transfer|card_payment|loan_payment|deposit|refund|fee|interest|tax|other)$');
  if item -> 'externalId' <> 'null' then
    perform private.read_text(item -> 'externalId', '^.{1,120}$');
  end if;
  if private.read_date(item -> 'occurredOn') > private.read_date(item -> 'postedOn') then
    perform private.fail('invalid_input', 'posted_before');
  elsif (private.read_positive_money(item -> 'amount')).unit <> unit then
    perform private.fail('unit_mismatch', 'amount');
  elsif item -> 'original' <> 'null' and (private.read_positive_money(item -> 'original')).unit = unit then
    perform private.fail('invalid_input', 'same_unit');
  end if;
  part := item -> 'installment';
  if part = 'null' then
    return;
  elsif private.read_text(part -> 'part', '^(whole|one)$') = 'whole' then
    perform private.require_keys(part, 'part', 'count');
    perform private.read_integer(part -> 'count', 2, 60);
  else
    perform private.require_keys(part, 'part', 'number', 'count', 'total');
    perform private.read_integer(part -> 'number', 1, private.read_integer(part -> 'count', 2, 60));
    if part -> 'total' <> 'null' and (private.read_positive_money(part -> 'total')).unit <> unit then
      perform private.fail('unit_mismatch', 'installment');
    end if;
  end if;
end
$$;

/* Cubre el documento y sus registros, para detectar después cualquier diferencia. */
create function private.import_hash(batch public.import_batches, records public.import_records[]) returns bytea
language sql stable set search_path = ''
as $$
  select private.content_hash('receive_import', jsonb_build_object(
    'batch', to_jsonb(batch) - array['content_hash', 'recorded_at'],
    'records', (select coalesce(jsonb_agg(to_jsonb(record) order by record.position), '[]') from unnest(records) record)))
$$;

create function private.audit_import(owner uuid, action text, entity uuid, detail jsonb) returns void
language sql set search_path = ''
as $$
  insert into public.audit_events (owner_id, actor, action, entity_id, detail)
  values (owner, 'session:' || (select auth.uid()), action, entity, detail)
$$;

/*
 * Guarda lo recibido completo o nada. Al documento lo identifican su conexión, su clave, la fuente y la versión de quien lo
 * leyó; repetirlo no escribe, salvo que traiga una parte que se había dejado fuera. Un registro se reconoce por su clave
 * dentro de la conexión, en cualquier situación: no se repite ni se modifica.
 */
create function private.receive_import(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
  connection public.connections;
  batch public.import_batches;
  previous public.import_batches;
  records public.import_records[] := '{}';
  fresh public.import_records[];
  section jsonb;
  source_ref text;
  source_unit text;
  kinds text[];
  account public.accounts;
  linked public.accounts[] := '{}';
  linked_refs text[] := '{}';
  received integer := 0;
  omitted integer := 0;
begin
  perform private.require_keys(
    request, 'connection', 'institutionId', 'sourceId', 'adapterVersion', 'document', 'sections', 'notices');
  perform private.require_keys(request -> 'document', 'key', 'name', 'issuedOn');
  owner := private.lock_owner();
  connection := private.import_connection(owner, request -> 'connection');
  batch.id := gen_random_uuid();
  batch.owner_id := owner;
  batch.connection_id := connection.id;
  batch.source := connection.source;
  batch.institution_id := private.read_text(request -> 'institutionId', '');
  batch.source_id := private.read_text(request -> 'sourceId', '');
  batch.adapter_version := private.read_integer(request -> 'adapterVersion', 1, 999999999);
  batch.document_key := private.read_text(request #> '{document,key}', '');
  batch.sections := '[]';

  select * into previous from public.import_batches known
  where known.connection_id = connection.id and known.document_key = batch.document_key
    and known.source_id = batch.source_id and known.adapter_version = batch.adapter_version
  order by known.number limit 1;

  batch.name := private.read_label(request #> '{document,name}');
  if request #> '{document,issuedOn}' <> 'null' then
    batch.issued_on := private.read_date(request #> '{document,issuedOn}');
  end if;
  batch.notices := private.read_array(request -> 'notices', 0, 200);
  perform private.require_keys(notice, 'code', 'locator'),
    private.read_text(notice -> 'code', '^(row_unreadable|balance_mismatch|totals_missing|section_unsupported)$'),
    case when notice -> 'locator' <> 'null' then private.read_text(notice -> 'locator', '^.{0,60}$') end
  from jsonb_array_elements(batch.notices) notice;

  for section in select * from jsonb_array_elements(private.read_array(request -> 'sections', 1, 10)) loop
    perform private.require_keys(section, 'account', 'accountId', 'records');
    perform private.require_keys(section -> 'account', 'ref', 'unit', 'products');
    source_ref := case when section #> '{account,ref}' <> 'null'
      then private.read_text(section #> '{account,ref}', '^[A-Za-z0-9*-]{1,8}$') end;
    source_unit := private.read_text(section #> '{account,unit}', '^[A-Z]{3}$');
    -- Una sección ya recibida se omite entera. Con otra cuenta sus claves serían otras y los mismos hechos quedarían en dos.
    if exists (
      select from public.import_batches known cross join jsonb_array_elements(known.sections) done
      where known.connection_id = connection.id and known.document_key = batch.document_key
        and known.source_id = batch.source_id and known.adapter_version = batch.adapter_version
        and done = jsonb_build_object('ref', source_ref, 'unit', source_unit)
    ) then
      omitted := omitted + jsonb_array_length(private.read_array(section -> 'records', 0, 2001));
      continue;
    end if;
    batch.sections := batch.sections || jsonb_build_object('ref', source_ref, 'unit', source_unit);
    kinds := array(
      select private.read_text(kind, '^[a-z_]+$')
      from jsonb_array_elements(private.read_array(section #> '{account,products}', 1, 11)) kind);
    if section -> 'accountId' <> 'null' then
      account := private.importable_account(owner, private.read_uuid(section -> 'accountId'), source_unit);
      if account.product_kind <> all (kinds) then
        perform private.fail('invalid_input', 'products');
      elsif source_ref is not null then
        linked := linked || account;
        linked_refs := linked_refs || source_ref;
      end if;
    else
      -- Un vínculo guardado no puede detener la recepción: si ya no sirve para este producto, el registro queda sin cuenta.
      select target.* into account from private.current_links(owner) link
      join public.accounts target on target.id = link.account_id
      where link.institution_id = batch.institution_id and link.ref = source_ref and link.unit = source_unit
        and target.product_kind = any (kinds);
    end if;

    perform private.require_keys(item, 'key', 'content'), private.read_text(item -> 'key', '^.{1,200}$'),
      private.check_import_content(item -> 'content', source_unit)
    from jsonb_array_elements(private.read_array(section -> 'records', 0, 2001)) item;
    select array_agg(row(
      gen_random_uuid(), owner, batch.id, connection.id, received + listed.place, listed.item ->> 'key', source_ref,
      source_unit, kinds, account.id, listed.item -> 'content')::public.import_records order by listed.place)
    into fresh
    from jsonb_array_elements(section -> 'records') with ordinality listed (item, place);
    records := records || coalesce(fresh, '{}');
    received := received + jsonb_array_length(section -> 'records');
  end loop;
  if (select count(distinct record.key) from unnest(records) record) <> received then
    perform private.fail('invalid_input', 'duplicated_key');
  end if;

  -- Quedan solo los nuevos, numerados de corrido.
  select coalesce(array_agg(row(
    record.id, record.owner_id, record.batch_id, record.connection_id, record.place, record.key, record.ref, record.unit,
    record.products, record.account_id, record.content)::public.import_records order by record.place), '{}')
  into records
  from (
    select listed.*, row_number() over (order by listed.position) as place from unnest(records) listed
    where not exists (
      select from public.import_records saved where saved.connection_id = connection.id and saved.key = listed.key)
  ) record;
  if previous.id is not null and cardinality(records) = 0 then
    return jsonb_build_object(
      'outcome', 'replayed', 'connectionId', connection.id, 'batchId', previous.id, 'known', previous.known,
      'added', (select count(*) from public.import_records saved where saved.batch_id = previous.id));
  end if;
  perform private.save_link(owner, batch.institution_id, chosen.ref, chosen.account)
  from (
    select linked_refs[place] as ref, linked[place] as account from generate_subscripts(linked_refs, 1) place order by place
  ) chosen;
  batch.known := omitted + received - cardinality(records);
  batch.number := (select coalesce(max(saved.number), 0) + 1 from public.import_batches saved where saved.owner_id = owner);
  batch.recorded_at := clock_timestamp();
  batch.content_hash := private.import_hash(batch, records);
  insert into public.import_batches values (batch.*);
  insert into public.import_records select record.* from unnest(records) record;
  perform private.audit_import(
    owner, 'receive_import', batch.id, jsonb_build_object('added', cardinality(records), 'known', batch.known));
  return jsonb_build_object(
    'outcome', 'created', 'connectionId', connection.id, 'batchId', batch.id, 'added', cardinality(records),
    'known', batch.known);
exception
  when numeric_value_out_of_range then perform private.fail('out_of_range');
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* -------------------------------------------------- Decidir */

create function private.decide(
  owner uuid, record uuid, action text, account uuid default null, entry uuid default null, note text default null
) returns void
language sql set search_path = ''
as $$
  insert into public.import_decisions (record_id, owner_id, version, action, account_id, entry_id, note)
  select record, owner, coalesce(max(previous.version), 0) + 1, decide.action, account, entry, decide.note
  from public.import_decisions previous where previous.record_id = record
$$;

/* El asiento mueve esa cuenta. Una apertura o una reversión no son hechos que un documento pueda respaldar. */
create function private.can_back(entry public.journal_entries, account uuid) returns boolean
language sql stable set search_path = ''
as $$
  select entry.kind not in ('opening', 'reversal') and exists (
    select from public.postings posting
    where posting.entry_id = entry.id and posting.account_id = account and posting.amount <> 0)
$$;

create function private.resolve_import_record(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  action text := private.read_text(request -> 'action', '^(link|assign|dismiss|reopen)$');
  owner uuid;
  record public.import_records;
  current record;
  entry public.journal_entries;
  account public.accounts;
  note private.label;
  repeated boolean := false;
  result text := 'pending';
begin
  case action
    when 'link' then perform private.require_keys(request, 'action', 'recordId', 'entryId');
    when 'assign' then perform private.require_keys(request, 'action', 'recordId', 'accountId');
    when 'dismiss' then perform private.require_keys(request, 'action', 'recordId', 'note');
    else perform private.require_keys(request, 'action', 'recordId');
  end case;
  owner := private.lock_owner();
  select * into record from public.import_records owned
  where owned.id = private.read_uuid(request -> 'recordId') and owned.owner_id = owner;
  if not found then
    perform private.fail('not_found', 'record');
  end if;
  select * into current from private.record_states(owner, array[record.id]);

  if action = 'link' then
    result := 'linked';
    select * into entry from public.journal_entries owned
    where owned.id = private.read_uuid(request -> 'entryId') and owned.owner_id = owner;
    repeated := current.state = 'linked' and current.entry_id is not distinct from entry.id;
    if not repeated then
      if current.state <> 'pending' then
        perform private.fail('already_resolved');
      elsif entry.id is null then
        perform private.fail('not_found', 'entry');
      elsif exists (select from public.journal_entries reversal where reversal.reverses_id = entry.id) then
        perform private.fail('already_reversed');
      elsif record.content ->> 'type' <> 'movement' or private.can_back(entry, current.account_id) is not true then
        perform private.fail('invalid_input', 'entry');
      -- Dos filas del mismo documento son dos hechos distintos.
      elsif exists (
        select from public.import_batches own
        join public.import_batches same on same.connection_id = own.connection_id and same.source_id = own.source_id
          and same.document_key = own.document_key
        join public.import_records sibling on sibling.batch_id = same.id
        join private.entry_records(array[entry.id]) backed on backed.record_id = sibling.id
        where own.id = record.batch_id and backed.state is not null and backed.account_id = current.account_id
      ) then
        perform private.fail('already_resolved', 'same_document');
      end if;
    end if;
  elsif action = 'assign' then
    if current.state <> 'pending' then
      perform private.fail('already_resolved');
    end if;
    account := private.importable_account(owner, private.read_uuid(request -> 'accountId'), record.unit);
    if account.product_kind <> all (record.products) then
      perform private.fail('invalid_input', 'products');
    end if;
    repeated := current.account_id is not distinct from account.id;
  elsif action = 'dismiss' then
    result := 'dismissed';
    if request -> 'note' <> 'null' then
      note := private.read_label(request -> 'note');
    end if;
    repeated := current.state = 'dismissed';
    if not repeated and current.state <> 'pending' then
      perform private.fail('already_resolved');
    end if;
  else
    repeated := current.state = 'pending';
    if current.state = 'confirmed' then
      perform private.fail('already_resolved');
    end if;
  end if;

  if not repeated then
    perform private.decide(owner, record.id, action, account.id, entry.id, note);
    perform private.audit_import(owner, 'resolve_import_record', record.id, jsonb_build_object('action', action));
  end if;
  return jsonb_build_object(
    'outcome', case when repeated then 'replayed' else 'created' end, 'recordId', record.id, 'state', result);
exception
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* Guarda el vínculo y completa los pendientes de esa identificación que no tienen cuenta y admiten ese producto. */
create function private.link_source_account(request jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
  institution text;
  source_ref text;
  account public.accounts;
  completed uuid[];
begin
  perform private.require_keys(request, 'institutionId', 'ref', 'unit', 'accountId');
  owner := private.lock_owner();
  institution := private.read_text(request -> 'institutionId', '');
  source_ref := private.read_text(request -> 'ref', '');
  account := private.importable_account(
    owner, private.read_uuid(request -> 'accountId'), private.read_text(request -> 'unit', '^[A-Z]{3}$'));
  perform private.save_link(owner, institution, source_ref, account);
  completed := array(
    select record.id from private.record_states(owner) states
    join public.import_records record on record.id = states.record_id
    join public.import_batches batch on batch.id = record.batch_id
    where states.state = 'pending' and states.account_id is null and batch.institution_id = institution
      and record.ref = source_ref and record.unit = account.unit and account.product_kind = any (record.products));
  perform private.decide(owner, target, 'assign', account.id) from unnest(completed) target;
  perform private.audit_import(
    owner, 'link_source_account', account.id, jsonb_build_object('updated', cardinality(completed)));
  return jsonb_build_object('accountId', account.id, 'updated', cardinality(completed));
exception
  when data_exception or integrity_constraint_violation then perform private.fail('invalid_input', sqlstate);
end
$$;

/* -------------------------------------------------- Permisos */

grant execute on function
  private.imported_record(text), private.imported_attempt(text), private.record_states(uuid, uuid[]),
  private.check_import(private.command_context, jsonb),
  private.import_connection(uuid, jsonb),
  private.importable_account(uuid, uuid, text), private.current_links(uuid),
  private.save_link(uuid, text, text, public.accounts), private.check_import_content(jsonb, text),
  private.import_hash(public.import_batches, public.import_records[]),
  private.audit_import(uuid, text, uuid, jsonb), private.decide(uuid, uuid, text, uuid, uuid, text),
  private.can_back(public.journal_entries, uuid)
to saldo_ledger;

grant execute on function private.import_states(uuid[]), private.entry_records(uuid[]), private.current_links(uuid)
to authenticated;
grant create on schema private to saldo_ledger;
alter function private.import_states(uuid[]) owner to saldo_ledger;
alter function private.entry_records(uuid[]) owner to saldo_ledger;
revoke create on schema private from saldo_ledger;

select private.publish_command(command) from unnest(array[
  'receive_import', 'resolve_import_record', 'link_source_account'
]) command;
