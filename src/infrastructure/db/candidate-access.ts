/** Solo para una base personal nueva y vacía. Cierra las RPC antes de configurar usuarios o publicar el candidato. */
export const CANDIDATE_ACCESS = `
do $candidate$
declare routine record; operator_name text := current_user;
begin
 if exists(select from public.owners) then raise exception 'El destino candidato debe estar vacío'; end if;
 for routine in
   select p.oid::regprocedure as signature, pg_get_userbyid(p.proowner) as owner_name from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='private' or (n.nspname='public' and p.prosrc ~ 'private[.]')
 loop
   if routine.owner_name='saldo_ledger' then execute 'set local role saldo_ledger';
   elsif routine.owner_name=operator_name then execute format('set local role %I',operator_name);
   else raise exception 'Revisar el propietario de la función candidata'; end if;
   execute format('revoke execute on function %s from public,anon,authenticated,service_role',routine.signature);
 end loop;
 execute 'set local role saldo_ledger';
 grant execute on function private.require_space_mfa(jsonb) to authenticated;
 execute format('set local role %I',operator_name);
 grant execute on function public.require_space_mfa(jsonb) to authenticated;
end $candidate$;
`

/** Paso administrativo opcional sobre el candidato vacío: MFA y alta vacía, sin abrir el ledger. */
export const CANDIDATE_SETUP_ACCESS = `
do $setup$
declare operator_name name:=current_user;
begin
 if exists(select from public.owners) then raise exception 'La preparación requiere un candidato vacío'; end if;
 if has_function_privilege('authenticated','public.open_account(jsonb)','EXECUTE') or
    has_function_privilege('authenticated','public.receive_import(jsonb)','EXECUTE') then
   raise exception 'Primero aplicar el cierre candidato';
 end if;
 execute 'set local role saldo_ledger';
 grant execute on function private.read_space(jsonb),private.initialize_space(jsonb) to authenticated;
 execute format('set local role %I',operator_name);
 grant execute on function public.read_space(jsonb),public.initialize_space(jsonb) to authenticated;
end $setup$;
`
