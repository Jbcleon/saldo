-- PLANTILLA ADMINISTRATIVA NO APLICADA. Requiere autorización y secretos cargados por canal privado.
-- Cron/pg_net y función deben existir; no instala extensiones ni guarda valores sensibles en este archivo.
-- Revisar todos los grants efectivos de la cola ANTES de programar: pg_net conserva el bearer descifrado mientras espera.
-- Solo el administrador/worker de red debe poder leer la cola. Las revocaciones no revocan grants directos de otros roles.
do $authorization$ begin
 if current_setting('saldo.backup_trigger_approved',true) is distinct from 'explicit-owner-approval'
 then raise exception 'Configuración no autorizada'; end if;
end $authorization$;
revoke all on table net.http_request_queue from public, anon, authenticated, service_role;
-- Verificar también saldo_api, lectores/operadores de backup y todos los roles no administrativos existentes.
-- No crear el job si cualquiera puede SELECT net.http_request_queue.
-- Vault: saldo_backup_trigger_origin = origen HTTPS exacto del proyecto, sin slash final;
-- saldo_backup_trigger_secret = secreto dedicado aleatorio (no service_role y no clave de firma de GitHub App).
-- No añadir la private key de GitHub App a PostgreSQL, cron.job, logs ni net.http_request_queue.
do $gate$
declare r record;
begin
 if current_setting('saldo.backup_trigger_approved',true) is distinct from 'explicit-owner-approval'
 then raise exception 'Programación no autorizada'; end if;
 for r in select rolname from pg_roles where
   (rolcanlogin and not rolsuper and rolname not in ('postgres','supabase_admin',current_user))
   or rolname in ('anon','authenticated','service_role','saldo_api','saldo_backup_reader','saldo_backup_operator')
 loop
   if has_table_privilege(r.rolname,'net.http_request_queue','SELECT')
   then raise exception 'Revisar privilegios efectivos de la cola antes de programar'; end if;
 end loop;
end $gate$;
select cron.schedule(
  'saldo-backup-dispatch',
  '17 1,9,17 * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'saldo_backup_trigger_origin') || '/functions/v1/backup-trigger',
      headers := jsonb_build_object('Content-Type','application/json','Authorization',
        'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'saldo_backup_trigger_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 45000
    );
  $job$
);
-- Guardar respuesta de pg_net y ejecuciones Cron en evidencia privada; éxito de HTTP no acredita respaldo restaurable.
