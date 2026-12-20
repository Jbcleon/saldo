import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { type MailSqlClient, PostgresMailSources, PostgresMailWorker } from '@/infrastructure/ingestion/mail/jobs'
import { outlookJobsPlan } from '@/infrastructure/ingestion/mail/jobs-plan'
import { outlookStorePlan } from '@/infrastructure/ingestion/mail/store-plan'
import { createDatabase, type TestDatabase } from './harness'

let db: TestDatabase, owner: string, active: PostgresMailWorker, lease: string
const suffix = randomUUID().replaceAll('-', '').slice(0, 10),
  ns = `mail_api_${suffix}`,
  custodian = `saldo_mail_custodian_${suffix}`,
  web = `saldo_mail_web_${suffix}`,
  worker = `saldo_mail_worker_${suffix}`
const subject = randomUUID(),
  other = randomUUID(),
  session = randomUUID(),
  otherSession = randomUUID()
const proof = { subject, session, aal: 'aal2' as const, expiresAt: Math.floor(Date.now() / 1000) + 3600 }
let first: PostgresMailWorker, second: PostgresMailWorker, sources: PostgresMailSources, activeClient: MailSqlClient
const input = { folder: 'bank-folder', from: '2020-01-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' }
const checkpoint = {
  phase: 'delta' as const,
  page: null,
  cursor: 'https://graph.microsoft.com/v1.0/me/mailFolders/bank-folder/messages/delta?$deltatoken=synthetic',
}
const detection = {
  provider: 'outlook',
  sourceKey: 'b'.repeat(64),
  reference: 'synthetic-message',
  name: 'Aviso sintético',
  receivedAt: '2025-12-31T12:00:00.000Z',
  kind: 'unrecognized' as const,
  request: null,
}
const adapt = (sql: string) =>
  sql
    .replaceAll('saldo_mail_custodian', custodian)
    .replaceAll('saldo_mail_worker', worker)
    .replaceAll('saldo_mail_web', web)
    .replaceAll('mail_api', ns)
async function platform(sql: string, values: unknown[] = []) {
  await db.admin.query('reset session authorization')
  try {
    return await db.admin.query(sql, values)
  } finally {
    await db.admin.query('set session authorization saldo_migrator')
  }
}
async function native(role: string) {
  const client = await db.connect()
  await client.query(`set role ${role}`)
  return {
    query: async (text: string, values?: unknown[]) => client.query(text.replaceAll('mail_api.', `${ns}.`), values),
  }
}
let webClient: MailSqlClient, firstClient: MailSqlClient, secondClient: MailSqlClient
async function authorization(operation: string, data: object = {}) {
  const result = await webClient.query('select mail_api.execute($1::jsonb,$2,$3::jsonb) result', [
    JSON.stringify(proof),
    operation,
    JSON.stringify(data),
  ])
  return result.rows[0]?.result
}
async function connectSource() {
  await authorization('save', { state: 's'.repeat(43), verifier: 'v'.repeat(43), createdAt: Date.now() })
  await authorization('consume', { state: 's'.repeat(43) })
  await authorization('persist', {
    accessToken: 'synthetic-access',
    refreshToken: 'synthetic-refresh',
    expiresAt: Date.now() + 3600000,
  })
}
beforeAll(async () => {
  db = await createDatabase()
  owner = await db.provision(subject)
  await db.provision(other)
  await platform(`create table auth.users(id uuid primary key,email_confirmed_at timestamptz,banned_until timestamptz);
  create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
  create table auth.mfa_factors(user_id uuid,status text);
  insert into auth.users values('${subject}',now(),null),('${other}',now(),null);
  insert into auth.sessions values('${session}','${subject}',null),('${otherSession}','${other}',null);
  insert into auth.mfa_factors values('${subject}','verified'),('${other}','verified');
  grant select on auth.users,auth.sessions,auth.mfa_factors to saldo_migrator;
  create schema vault;create table vault.secrets(id uuid primary key default gen_random_uuid(),secret text);
  create view vault.decrypted_secrets as select id,secret as decrypted_secret from vault.secrets;
  create function vault.create_secret(new_secret text,new_name text default null,new_description text default null,new_key_id uuid default null) returns uuid language sql security definer set search_path='' as $$insert into vault.secrets(secret) values(new_secret) returning id$$;
  create function vault.update_secret(secret_id uuid,new_secret text default null,new_name text default null,new_description text default null,new_key_id uuid default null) returns void language sql security definer set search_path='' as $$update vault.secrets set secret=new_secret where id=secret_id$$;
  alter schema vault owner to saldo_migrator;alter table vault.secrets owner to saldo_migrator;alter view vault.decrypted_secrets owner to saldo_migrator;
  alter function vault.create_secret(text,text,text,uuid) owner to saldo_migrator;alter function vault.update_secret(uuid,text,text,text,uuid) owner to saldo_migrator;
  revoke all on schema vault from public;revoke all on all tables in schema vault from public;revoke all on all functions in schema vault from public;`)
  await db.admin.query(adapt(outlookStorePlan()))
  await db.admin.query(adapt(outlookJobsPlan()))
  await db.admin.query(`grant ${web},${worker} to saldo_api`)
  webClient = await native(web)
  firstClient = await native(worker)
  secondClient = await native(worker)
  first = new PostgresMailWorker(firstClient)
  second = new PostgresMailWorker(secondClient)
  sources = new PostgresMailSources(webClient, proof)
  await db.admin.query(
    `insert into ${ns}.worker_configuration(owner_id,reader_version,approved_sources) values($1,repeat('a',64),'[]')`,
    [owner],
  )
  await connectSource()
  await sources.configure(input)
})
afterAll(() => db?.drop())
it('cerrado por defecto y configuración solo para sesión MFA del propietario fijado', async () => {
  expect(await first.claim()).toBeNull()
  expect(await sources.status()).toMatchObject({
    enabled: false,
    job: { phase: 'history', detected: '0', from: input.from },
  })
  await expect(
    new PostgresMailSources(webClient, { ...proof, subject: other, session: otherSession }).status(),
  ).rejects.toThrow('no está disponible')
  await expect(new PostgresMailSources(webClient, { ...proof, aal: 'aal1' as 'aal2' }).status()).rejects.toThrow(
    'no está disponible',
  )
  await expect(
    webClient.query('select mail_api.jobs($1::jsonb,$2,$3::jsonb) result', [
      JSON.stringify(proof),
      'configure',
      JSON.stringify({ ...input, ownerId: other }),
    ]),
  ).rejects.toThrow('Invalid mail source')
})
it('dos workers concurrentes reciben exactamente una concesión y no un propietario elegido por caller', async () => {
  await db.admin.query(`update ${ns}.worker_configuration set enabled=true`)
  const result = await Promise.all([first.claim(), second.claim()])
  expect(result.filter(Boolean)).toHaveLength(1)
  const index = result[0] ? 0 : 1
  active = index === 0 ? first : second
  activeClient = index === 0 ? firstClient : secondClient
  const selected = result[index]
  if (!selected) throw new Error('No se recibió concesión sintética')
  lease = selected.lease
  expect(result[index]?.period.from).toBe(input.from)
  await expect(
    activeClient.query('select mail_api.work($1,$2::jsonb) result', ['claim', JSON.stringify({ ownerId: other })]),
  ).rejects.toThrow('Invalid worker request')
})
it('fallar a mitad de commit revierte tanto filas como checkpoint', async () => {
  await expect(
    activeClient.query('select mail_api.work($1,$2::jsonb) result', [
      'commit',
      JSON.stringify({ lease, rows: [detection, { ...detection, sourceKey: 'invalid' }], checkpoint, reset: false }),
    ]),
  ).rejects.toThrow()
  expect((await db.admin.query('select count(*)::int n from public.detected_imports')).rows[0].n).toBe(0)
  expect((await sources.status()).job?.phase).toBe('history')
})
it('persistencia idempotente con checkpoint atómico no escribe asientos ni accede a otra identidad', async () => {
  await active.commit([detection], checkpoint)
  await active.commit([detection], checkpoint)
  expect(await active.known([detection.sourceKey, 'c'.repeat(64)])).toEqual([detection.sourceKey])
  expect(await sources.status()).toMatchObject({ job: { detected: '1', phase: 'delta' } })
  expect((await db.admin.query('select count(*)::int n from public.journal_entries')).rows[0].n).toBe(0)
  expect((await db.admin.query('select owner_id from public.detected_imports')).rows).toEqual([{ owner_id: owner }])
})
it('un cambio de versión aprobada invalida la concesión en curso', async () => {
  await db.admin.query(`update ${ns}.worker_configuration set reader_version=repeat('d',64)`)
  await expect(active.commit([{ ...detection, sourceKey: 'e'.repeat(64) }], checkpoint)).rejects.toThrow(
    'no está disponible',
  )
  await db.admin.query(`update ${ns}.worker_configuration set reader_version=repeat('a',64)`)
})
it('renueva y confirma el refresh antes de devolver el token al worker', async () => {
  await authorization('rotate', { accessToken: 'old', refreshToken: 'old-refresh', expiresAt: Date.now() + 1000 })
  const send = (async () =>
    Response.json({
      access_token: 'renewed',
      refresh_token: 'new-refresh',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'https://graph.microsoft.com/Mail.Read',
    })) as typeof fetch
  expect(
    await active.accessToken(
      {
        clientId: subject,
        clientSecret: 'synthetic-client-secret',
        callback: 'https://saldo.example.test/fuentes/outlook/retorno',
      },
      send,
    ),
  ).toBe('renewed')
  expect(await authorization('read')).toMatchObject({ refreshToken: 'new-refresh' })
})
it('reanudar OAuth cancela la concesión y exige reconfigurar la fuente sin borrar detecciones', async () => {
  await authorization('save', { state: 'n'.repeat(43), verifier: 'v'.repeat(43), createdAt: Date.now() })
  expect((await sources.status()).job).toBeNull()
  await expect(sources.configure(input)).rejects.toThrow('no está disponible')
  await expect(active.commit([detection], checkpoint)).rejects.toThrow('no está disponible')
  expect((await db.admin.query('select count(*)::int n from public.detected_imports')).rows[0].n).toBe(1)
  await authorization('consume', { state: 'n'.repeat(43) })
  await authorization('persist', {
    accessToken: 'synthetic-reconnected',
    refreshToken: 'synthetic-reconnected-refresh',
    expiresAt: Date.now() + 3600000,
  })
  await sources.configure(input)
})
it('baneo o falta de factor impiden continuar en background aunque quede el token OAuth', async () => {
  await platform("update auth.users set banned_until=now()+interval '1 hour' where id=$1", [subject])
  expect(await first.claim()).toBeNull()
  await platform('update auth.users set banned_until=null where id=$1', [subject])
  await platform("update auth.mfa_factors set status='unverified' where user_id=$1", [subject])
  expect(await first.claim()).toBeNull()
  await platform("update auth.mfa_factors set status='verified' where user_id=$1", [subject])
})
it('rol técnico no tiene LOGIN, finanzas, Auth, Vault, tablas operacionales ni membresía custodio', async () => {
  const { rows } = await db.admin.query(
    `select rolcanlogin,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolinherit,
  has_table_privilege($1,'public.journal_entries','INSERT') financial,
  has_table_privilege($1,'auth.users','SELECT') auth,
  has_table_privilege($1,'vault.decrypted_secrets','SELECT') vault,
  has_table_privilege($1,$2,'SELECT') jobs,
  pg_has_role($1,$3,'MEMBER') custodian from pg_roles where rolname=$1`,
    [worker, `${ns}.jobs`, custodian],
  )
  expect(Object.values(rows[0])).toEqual(Array(11).fill(false))
  const privileges = await db.admin.query(
    `select has_function_privilege($1,$2,'EXECUTE') work,has_function_privilege($3,$2,'EXECUTE') web`,
    [worker, `${ns}.work(text,jsonb)`, web],
  )
  expect(privileges.rows[0]).toEqual({ work: true, web: false })
})
