-- PLAN NO APLICADO. Solo tras revisión/autorización del scheduler y de sus secretos limitados.
-- No instala extensiones, roles, recursos ni secretos. Ejecutar como administrador de cron ya revisado.
begin;
do $approval$ begin
 if current_setting('saldo.hosted_scheduler_approved',true) is distinct from 'explicit-owner-approval'
 then raise exception 'Scheduler no autorizado'; end if;
end $approval$;
-- No modificar roles de plataforma. Revocar solo PUBLIC y roles API conocidos; los grants desconocidos bloquean.
revoke select on table net.http_request_queue from public,anon,authenticated,service_role;
revoke select(headers) on table net.http_request_queue from public,anon,authenticated,service_role;
do $queue_guard$
declare r record;
begin
 if exists(select from pg_class c cross join lateral aclexplode(c.relacl) a
   where c.oid='net.http_request_queue'::regclass and a.grantee=0 and a.privilege_type='SELECT')
 or exists(select from pg_attribute c cross join lateral aclexplode(c.attacl) a
   where c.attrelid='net.http_request_queue'::regclass and c.attname='headers' and a.grantee=0 and a.privilege_type='SELECT')
 then raise exception 'Revisar acceso PUBLIC a la cola'; end if;
 for r in select oid,rolname from pg_roles where not rolsuper and rolname not in (current_user,'postgres','supabase_admin','pg_read_all_data')
 loop
   if has_table_privilege(r.rolname,'net.http_request_queue','SELECT')
     or has_column_privilege(r.rolname,'net.http_request_queue','headers','SELECT')
     or exists(select from pg_roles target where pg_has_role(r.oid,target.oid,'SET')
       and (has_table_privilege(target.oid,'net.http_request_queue','SELECT')
         or has_column_privilege(target.oid,'net.http_request_queue','headers','SELECT')))
   then raise exception 'Privilegios desconocidos de cola: revisión administrativa necesaria'; end if;
 end loop;
end $queue_guard$;
-- Vault contiene SOLO origen Edge personal exacto HTTPS y bearer cron limitado, distintos de los secretos BFF.
-- El administrador carga esos dos valores por un canal privado. Nunca agregar OAuth, DB pwd o secretos BFF.
select cron.schedule('saldo-hosted-backup','17 1,9,17 * * *',$command$
do $backup$
declare edge_origin text; cron_secret text; r record;
begin
 if not exists(select from backup_api.job_clock c where c.singleton and c.enabled
   and (c.last_slot is null or c.last_slot<floor(extract(epoch from clock_timestamp())/28800)::bigint))
   or not exists(select from backup_api.configuration c where c.singleton)
 then return; end if;
 -- Comprobar drift de permisos también antes de cada HTTP, no solo al instalar el job.
 for r in select oid,rolname from pg_roles where not rolsuper and rolname not in (current_user,'postgres','supabase_admin','pg_read_all_data')
 loop
   if has_table_privilege(r.rolname,'net.http_request_queue','SELECT')
     or has_column_privilege(r.rolname,'net.http_request_queue','headers','SELECT')
     or exists(select from pg_roles target where pg_has_role(r.oid,target.oid,'SET')
       and (has_table_privilege(target.oid,'net.http_request_queue','SELECT')
         or has_column_privilege(target.oid,'net.http_request_queue','headers','SELECT')))
   then raise exception 'Drift de permisos de cola: despacho bloqueado'; end if;
 end loop;
 select decrypted_secret into strict edge_origin from vault.decrypted_secrets where name='saldo_hosted_edge_origin';
 select decrypted_secret into strict cron_secret from vault.decrypted_secrets where name='saldo_hosted_cron_secret';
 if edge_origin !~ '^https://[a-z0-9]+[.]supabase[.]co$' or cron_secret !~ '^[A-Za-z0-9_-]{43,128}$'
 then raise exception 'Configuración limitada del scheduler inválida'; end if;
 perform net.http_post(url:=edge_origin||'/functions/v1/backup-relay',
  headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||cron_secret),
  body:='{}'::jsonb,timeout_milliseconds:=55000);
end $backup$;
$command$);
select cron.schedule('saldo-hosted-mail','* * * * *',$command$
do $mail$
declare edge_origin text; cron_secret text; r record;
begin
 if not exists(
  select from mail_api.worker_configuration c join mail_api.jobs j on j.owner_id=c.owner_id
  where c.singleton and c.enabled and j.next_due<=clock_timestamp()
   and (j.lease is null or (j.leased_until is not null and j.leased_until<=clock_timestamp()))
   and exists(select from mail_api.authorizations a where a.owner_id=c.owner_id)
   and not exists(select from mail_api.pending p where p.owner_id=c.owner_id)
 ) then return; end if;
 -- Comprobar drift de permisos también antes de cada HTTP, no solo al instalar el job.
 for r in select oid,rolname from pg_roles where not rolsuper and rolname not in (current_user,'postgres','supabase_admin','pg_read_all_data')
 loop
   if has_table_privilege(r.rolname,'net.http_request_queue','SELECT')
     or has_column_privilege(r.rolname,'net.http_request_queue','headers','SELECT')
     or exists(select from pg_roles target where pg_has_role(r.oid,target.oid,'SET')
       and (has_table_privilege(target.oid,'net.http_request_queue','SELECT')
         or has_column_privilege(target.oid,'net.http_request_queue','headers','SELECT')))
   then raise exception 'Drift de permisos de cola: despacho bloqueado'; end if;
 end loop;
 select decrypted_secret into strict edge_origin from vault.decrypted_secrets where name='saldo_hosted_edge_origin';
 select decrypted_secret into strict cron_secret from vault.decrypted_secrets where name='saldo_hosted_cron_secret';
 if edge_origin !~ '^https://[a-z0-9]+[.]supabase[.]co$' or cron_secret !~ '^[A-Za-z0-9_-]{43,128}$'
 then raise exception 'Configuración limitada del scheduler inválida'; end if;
 perform net.http_post(url:=edge_origin||'/functions/v1/mail-relay',
  headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||cron_secret),
  body:='{}'::jsonb,timeout_milliseconds:=55000);
end $mail$;
$command$);
commit;
