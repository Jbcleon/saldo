-- Detecciones mínimas antes de recibirlas con la sesión de quien revisa. Ninguna detección escribe en el ledger.
create table public.detected_imports (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references public.owners,
 provider text not null check(char_length(provider)<=40 and provider ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
 source_key text not null check(source_key ~ '^[a-f0-9]{64}$'),
 reader_version text not null check(reader_version ~ '^[a-f0-9]{64}$'),
 reference text not null check(char_length(reference) between 1 and 1024),
 name private.label not null,
 received_at timestamptz not null,
 kind text not null check(kind in ('ready','unrecognized','untrusted','document')),
 request jsonb,
 detected_at timestamptz not null default clock_timestamp(),
 check((kind='ready')=(request is not null)),
 check(request is null or (jsonb_typeof(request)='object' and octet_length(request::text)<=2097152)),
 check(request is null or ((request#>>'{document,key}') is not distinct from source_key
  and (request#>>'{connection,provider}') is not distinct from provider
  and (request#>>'{connection,channel}') is not distinct from 'email'::text)),
 unique(owner_id,provider,source_key,reader_version),
 unique(id,owner_id)
);
create index detected_imports_owner on public.detected_imports(owner_id,detected_at,id);
alter table public.import_batches add unique(id,owner_id);
create table public.detection_receipts (
 detection_id uuid primary key,
 owner_id uuid not null references public.owners,
 batch_id uuid not null,
 received_at timestamptz not null default clock_timestamp(),
 foreign key(detection_id,owner_id) references public.detected_imports(id,owner_id),
 foreign key(batch_id,owner_id) references public.import_batches(id,owner_id)
);
create index detection_receipts_owner on public.detection_receipts(owner_id);
select private.protect_history('public.detected_imports');
revoke insert on public.detected_imports from saldo_ledger;
drop policy ledger_insert on public.detected_imports;
select private.protect_history('public.detection_receipts');

create function private.detection_json(item public.detected_imports) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',item.id,'provider',item.provider,'sourceKey',item.source_key,
 'reference',item.reference,'name',item.name,'receivedAt',private.instant(item.received_at),
 'kind',item.kind,'request',item.request)
$$;
grant execute on function private.detection_json(public.detected_imports) to saldo_ledger;

create function private.read_detections(request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
 owner uuid:=private.current_owner(); after_id uuid; only_ready boolean;
 anchor public.detected_imports; items jsonb; next_id uuid; counts jsonb;
begin
 perform private.require_keys(request,'after','kind');
 if owner is null then perform private.fail('unauthenticated'); end if;
 only_ready:=private.read_text(request->'kind','^(all|ready)$')='ready';
 if request->'after'<>'null'::jsonb then
  after_id:=private.read_uuid(request->'after');
  select * into anchor from public.detected_imports d where d.id=after_id and d.owner_id=owner;
  if not found then perform private.fail('not_found','detection'); end if;
 end if;
 select jsonb_build_object('ready',count(*) filter(where kind='ready'),
  'unrecognized',count(*) filter(where kind='unrecognized'),'untrusted',count(*) filter(where kind='untrusted'),
  'document',count(*) filter(where kind='document')) into counts
 from public.detected_imports d where d.owner_id=owner
 and not exists(select from public.detection_receipts r where r.detection_id=d.id and r.owner_id=owner);
 with remaining as (
  select d.* from public.detected_imports d where d.owner_id=owner and (not only_ready or d.kind='ready')
   and (after_id is null or (d.detected_at,d.id)>(anchor.detected_at,anchor.id))
   and not exists(select from public.detection_receipts r where r.detection_id=d.id and r.owner_id=owner)
  order by d.detected_at,d.id limit 21
 ), visible as (select * from remaining order by detected_at,id limit 20)
 select coalesce(jsonb_agg(private.detection_json(v::public.detected_imports) order by v.detected_at,v.id),'[]'::jsonb),
   case when (select count(*) from remaining)>20 then
    (select id from visible order by detected_at desc,id desc limit 1) end
 into items,next_id from visible v;
 return jsonb_build_object('records',items,'next',next_id,'counts',counts);
end $$;

create function private.acknowledge_detection(input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner uuid; detection public.detected_imports; known public.detection_receipts; batch uuid;
begin
 perform private.require_keys(input,'detectionId','batchId');
 owner:=private.lock_owner();
 select * into detection from public.detected_imports d
 where d.id=private.read_uuid(input->'detectionId') and d.owner_id=owner;
 if not found or detection.kind<>'ready' then perform private.fail('not_found','detection'); end if;
 batch:=private.read_uuid(input->'batchId');
 select * into known from public.detection_receipts r where r.detection_id=detection.id and r.owner_id=owner;
 if found then
  if known.batch_id<>batch then perform private.fail('idempotency_conflict'); end if;
  return jsonb_build_object('outcome','replayed');
 end if;
 if not exists(select from public.import_batches b join public.connections c on c.id=b.connection_id and c.owner_id=b.owner_id
  where b.id=batch and b.owner_id=owner and b.document_key=detection.source_key and c.provider=detection.provider
   and b.source_id=(detection.request->>'sourceId') and b.adapter_version=(detection.request->>'adapterVersion')::integer)
 then perform private.fail('not_found','batch'); end if;
 insert into public.detection_receipts(detection_id,owner_id,batch_id) values(detection.id,owner,batch);
 return jsonb_build_object('outcome','created');
end $$;
select private.publish_command(command) from unnest(array['read_detections','acknowledge_detection']) command;
revoke all on function public.read_detections(jsonb),public.acknowledge_detection(jsonb) from public,anon,service_role;
do $permissions$
declare migration_role name:=current_user;
begin
 execute 'set local role saldo_ledger';
 revoke all on function private.read_detections(jsonb),private.acknowledge_detection(jsonb) from public,anon,service_role;
 execute format('set local role %I',migration_role);
end $permissions$;

-- Mantener la exportación completa sin modificar una migración aplicada ni incluir secretos operacionales.
grant create on schema private to saldo_ledger;
do $export_update$
declare definition text; migration_role name:=current_user;
begin
 definition:=pg_get_functiondef('private.export_space(jsonb)'::regprocedure);
 if position('''sync_runs'',''sync_results''' in definition)=0 then raise exception 'Revisar contrato de exportación'; end if;
 definition:=replace(definition,'''sync_runs'',''sync_results''','''sync_runs'',''sync_results'',''detected_imports'',''detection_receipts''');
 execute 'set local role saldo_ledger';
 execute definition;
 execute format('set local role %I',migration_role);
end $export_update$;
revoke create on schema private from saldo_ledger;
