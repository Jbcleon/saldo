/** Instalación administrativa separada: no concede acceso financiero ni se ejecuta al arrancar la aplicación. */
export function outlookStorePlan(): string {
  return `
create role saldo_mail_custodian nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
create role saldo_mail_web nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
grant saldo_mail_custodian to current_user with inherit false,set true;
create schema mail_api;
revoke all on schema mail_api from public,anon,authenticated,service_role;
grant usage on schema mail_api to saldo_mail_custodian,saldo_mail_web;
create table mail_api.authorizations (
 owner_id uuid primary key references public.owners,
 secret_id uuid not null unique,
 connected_at timestamptz not null default clock_timestamp()
);
create table mail_api.pending (
 owner_id uuid primary key references public.owners,
 session_id uuid not null,
 state_sha256 text not null check(state_sha256 ~ '^[a-f0-9]{64}$'),
 secret_id uuid not null unique,
 created_at timestamptz not null default clock_timestamp(),
 consumed_at timestamptz
);
alter table mail_api.authorizations enable row level security;
alter table mail_api.authorizations force row level security;
alter table mail_api.pending enable row level security;
alter table mail_api.pending force row level security;
revoke all on mail_api.authorizations,mail_api.pending from public,anon,authenticated,service_role,saldo_mail_web;
grant select,insert,update,delete on mail_api.authorizations,mail_api.pending to saldo_mail_custodian;
create policy mail_grant_custody on mail_api.authorizations to saldo_mail_custodian using(true) with check(true);
create policy mail_pending_custody on mail_api.pending to saldo_mail_custodian using(true) with check(true);

-- El servidor verifica la firma mediante Auth antes de llamar. La función vuelve a comprobar
-- sesión vigente, correo confirmado, segundo factor y vínculo; nunca recibe owner_id.
create function mail_api.owner(proof jsonb) returns uuid
language plpgsql stable security definer set search_path='' as $owner$
declare result uuid;
begin
 if proof is null or jsonb_typeof(proof)<>'object'
   or proof - array['subject','session','aal','expiresAt'] <> '{}'::jsonb
   or coalesce(proof->>'aal','')<>'aal2'
   or coalesce(proof->>'expiresAt','') !~ '^[0-9]{10}$'
   or (proof->>'expiresAt')::bigint <= extract(epoch from now())
 then raise exception 'Invalid mail session'; end if;
 select l.owner_id into result from private.identity_links l
 join auth.users u on u.id::text=l.subject
 join auth.sessions s on s.user_id=u.id and s.id=(proof->>'session')::uuid
 where l.subject=proof->>'subject' and l.revoked_at is null and u.email_confirmed_at is not null
   and (s.not_after is null or s.not_after>now())
   and exists(select from auth.mfa_factors f where f.user_id=u.id and f.status='verified');
 if result is null then raise exception 'Invalid mail session'; end if;
 return result;
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception 'Invalid mail session';
end $owner$;
revoke all on function mail_api.owner(jsonb) from public,anon,authenticated,service_role,saldo_mail_web;
grant execute on function mail_api.owner(jsonb) to saldo_mail_custodian;
grant usage on schema vault to saldo_mail_custodian;
grant select on vault.decrypted_secrets to saldo_mail_custodian;
grant select(id),delete on vault.secrets to saldo_mail_custodian;
grant execute on function vault.create_secret(text,text,text,uuid),vault.update_secret(uuid,text,text,text,uuid) to saldo_mail_custodian;

create function mail_api.execute(proof jsonb,operation text,input jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $mail$
declare
 owner uuid; pending mail_api.pending; saved_grant mail_api.authorizations;
 secret uuid; payload jsonb;
begin
 owner := mail_api.owner(proof);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner::text,92613));
 select * into pending from mail_api.pending p where p.owner_id=owner;
 select * into saved_grant from mail_api.authorizations a where a.owner_id=owner;
 if input is null or jsonb_typeof(input)<>'object' then raise exception 'Invalid mail request'; end if;
 if operation='status' then
   if input<>'{}'::jsonb then raise exception 'Invalid mail request'; end if;
   return jsonb_build_object('connected',saved_grant.owner_id is not null,'connectedAt',saved_grant.connected_at);
 elsif operation='save' then
   if input - array['state','verifier','createdAt'] <> '{}'::jsonb
     or coalesce(input->>'state','') !~ '^[A-Za-z0-9_-]{43}$'
     or coalesce(input->>'verifier','') !~ '^[A-Za-z0-9_-]{43}$'
     or coalesce(input->>'createdAt','') !~ '^[0-9]{13}$'
     or abs((input->>'createdAt')::bigint - extract(epoch from clock_timestamp())*1000)>60000
   then raise exception 'Invalid mail request'; end if;
   if pending.secret_id is not null then
     delete from mail_api.pending p where p.owner_id=owner;
     delete from vault.secrets where id=pending.secret_id;
   end if;
   secret := vault.create_secret(input::text);
   insert into mail_api.pending(owner_id,session_id,state_sha256,secret_id)
     values(owner,(proof->>'session')::uuid,encode(sha256(convert_to(input->>'state','UTF8')),'hex'),secret);
   return '{}'::jsonb;
 elsif operation='consume' then
   if input - array['state'] <> '{}'::jsonb or coalesce(input->>'state','') !~ '^[A-Za-z0-9_-]{43}$'
   then raise exception 'Invalid mail request'; end if;
   if pending.owner_id is null or pending.consumed_at is not null
     or pending.session_id<>(proof->>'session')::uuid
     or pending.created_at<clock_timestamp()-interval '10 minutes'
     or pending.state_sha256<>encode(sha256(convert_to(input->>'state','UTF8')),'hex')
   then return null; end if;
   select decrypted_secret::jsonb into payload from vault.decrypted_secrets where id=pending.secret_id;
   update mail_api.pending p set consumed_at=clock_timestamp() where p.owner_id=owner;
   return payload;
 elsif operation in ('persist','rotate') then
   if input - array['accessToken','refreshToken','expiresAt'] <> '{}'::jsonb
     or coalesce(jsonb_typeof(input->'accessToken'),'')<>'string'
     or coalesce(jsonb_typeof(input->'refreshToken'),'')<>'string'
     or length(coalesce(input->>'accessToken','')) not between 1 and 32768
     or length(coalesce(input->>'refreshToken','')) not between 1 and 16384
     or coalesce(input->>'expiresAt','') !~ '^[0-9]{13}$'
     or (input->>'expiresAt')::bigint not between extract(epoch from clock_timestamp())*1000 and extract(epoch from clock_timestamp())*1000+86400000
   then raise exception 'Invalid mail authorization'; end if;
   if operation='persist' and (pending.owner_id is null or pending.consumed_at is null
     or pending.session_id<>(proof->>'session')::uuid
     or pending.consumed_at<clock_timestamp()-interval '2 minutes')
   then raise exception 'Invalid mail authorization'; end if;
   if operation='rotate' and saved_grant.owner_id is null then raise exception 'Invalid mail authorization'; end if;
   if saved_grant.owner_id is null then
     secret := vault.create_secret(input::text);
     insert into mail_api.authorizations(owner_id,secret_id) values(owner,secret);
   else
     perform vault.update_secret(saved_grant.secret_id,input::text);
   end if;
   if operation='persist' then
     delete from mail_api.pending p where p.owner_id=owner;
     delete from vault.secrets where id=pending.secret_id;
   end if;
   return '{}'::jsonb;
 elsif operation='read' then
   if input<>'{}'::jsonb then raise exception 'Invalid mail request'; end if;
   return (select decrypted_secret::jsonb from vault.decrypted_secrets where id=saved_grant.secret_id);
 elsif operation='disconnect' then
   if input<>'{}'::jsonb then raise exception 'Invalid mail request'; end if;
   delete from mail_api.authorizations a where a.owner_id=owner;
   delete from mail_api.pending p where p.owner_id=owner;
   delete from vault.secrets where id in (saved_grant.secret_id,pending.secret_id);
   return '{}'::jsonb;
 end if;
 raise exception 'Invalid mail operation';
end $mail$;
revoke all on function mail_api.execute(jsonb,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function mail_api.execute(jsonb,text,jsonb) to saldo_mail_web;
grant create on schema mail_api to saldo_mail_custodian;
alter function mail_api.execute(jsonb,text,jsonb) owner to saldo_mail_custodian;
revoke create on schema mail_api from saldo_mail_custodian;
-- Sin LOGIN, sin exposición en Data API y sin programación: requieren provisión y activación revisadas.
`
}
