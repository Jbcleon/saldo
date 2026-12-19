import { BACKUP_TABLES } from './backup'

/** El propietario se fija administrativamente en la configuración, nunca se recibe como argumento del runner. */
export function ownedSnapshotFunction(schema: string): string {
  if (!/^\d{14}_[a-z_]+\.sql$/.test(schema)) throw new Error('Versión de esquema inválida')
  const names = BACKUP_TABLES.map((name) => `'${name}'`).join(',')
  return `create or replace function backup_api.snapshot() returns text
language plpgsql stable security definer set search_path='' set timezone='UTC' as $owned_snapshot$
declare name text; content text; predicate text; owner uuid; body text[]:=array[]::text[]; manifest jsonb:='[]'::jsonb;
 expected constant text[]:=array[${names}];
begin
 select owner_id into strict owner from backup_api.configuration where singleton;
 if not exists(select from public.owners where id=owner) then raise exception 'Propietario de respaldo no disponible'; end if;
 if exists(select from pg_class where relkind in ('r','p') and relnamespace in ('public'::regnamespace,'private'::regnamespace)
   and format('%s.%s',relnamespace::regnamespace,relname) <> all(expected || array['public.units'])) then raise exception 'Revisar catálogo de respaldo'; end if;
 foreach name in array expected loop
   predicate:=case name when 'public.official_quotes' then '' when 'public.owners' then ' where t.id=$1' else ' where t.owner_id=$1' end;
   execute format('select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text collate "C"), ''[]'')::text from %s t%s',name,predicate) into content using owner;
   body:=array_append(body,content);
   manifest:=manifest || jsonb_build_array(jsonb_build_object('name',name,'sha256',encode(sha256(convert_to(content,'UTF8')),'hex')));
 end loop;
 return jsonb_build_object('format',1,'schema','${schema}','tables',manifest)::text || E'\n' || array_to_string(body,E'\n');
end $owned_snapshot$;`
}
