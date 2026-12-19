import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { PostgresOutlookStore } from '@/infrastructure/ingestion/mail/store'
import { outlookStorePlan } from '@/infrastructure/ingestion/mail/store-plan'
import { createDatabase, type TestDatabase } from './harness'

let db: TestDatabase
const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const custodian = `saldo_mail_custodian_${suffix}`,
  web = `saldo_mail_web_${suffix}`,
  ns = `mail_api_${suffix}`
const subject = randomUUID(),
  other = randomUUID(),
  session = randomUUID(),
  otherSession = randomUUID()
const proof = () => ({ subject, session, aal: 'aal2' as const, expiresAt: Math.floor(Date.now() / 1000) + 3600 })
const pending = () => ({ state: 's'.repeat(43), verifier: 'v'.repeat(43), createdAt: Date.now() })
const grant = () => ({
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresAt: Date.now() + 3600000,
})
async function platform(sql: string, values: unknown[] = []) {
  await db.admin.query('reset session authorization')
  try {
    return await db.admin.query(sql, values)
  } finally {
    await db.admin.query('set session authorization saldo_migrator')
  }
}
async function run(operation: string, input: object = {}, identity: object = proof(), client = db.api) {
  await client.query('begin')
  try {
    await client.query(`set local role ${web}`)
    const result = await client.query(`select ${ns}.execute($1::jsonb,$2,$3::jsonb) result`, [
      JSON.stringify(identity),
      operation,
      JSON.stringify(input),
    ])
    await client.query('commit')
    return result.rows[0].result
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}
beforeAll(async () => {
  db = await createDatabase()
  await db.provision(subject)
  await db.provision(other)
  await platform(`create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
    create table auth.mfa_factors(user_id uuid,status text);
    insert into auth.users values('${subject}',now()),('${other}',now());
    insert into auth.sessions values('${session}','${subject}',null),('${otherSession}','${other}',null);
    insert into auth.mfa_factors values('${subject}','verified'),('${other}','verified');
    grant select on auth.users,auth.sessions,auth.mfa_factors to saldo_migrator;
    create schema vault; create table vault.secrets(id uuid primary key default gen_random_uuid(),secret text);
    create view vault.decrypted_secrets as select id,secret as decrypted_secret from vault.secrets;
    create function vault.create_secret(new_secret text,new_name text default null,new_description text default null,new_key_id uuid default null) returns uuid language sql security definer set search_path='' as $$insert into vault.secrets(secret) values(new_secret) returning id$$;
    create function vault.update_secret(secret_id uuid,new_secret text default null,new_name text default null,new_description text default null,new_key_id uuid default null) returns void language sql security definer set search_path='' as $$update vault.secrets set secret=new_secret where id=secret_id$$;
    alter schema vault owner to saldo_migrator; alter table vault.secrets owner to saldo_migrator; alter view vault.decrypted_secrets owner to saldo_migrator;
    alter function vault.create_secret(text,text,text,uuid) owner to saldo_migrator;
    alter function vault.update_secret(uuid,text,text,text,uuid) owner to saldo_migrator;
    revoke all on schema vault from public; revoke all on all tables in schema vault from public; revoke all on all functions in schema vault from public;`)
  await db.admin.query(
    outlookStorePlan()
      .replaceAll('saldo_mail_custodian', custodian)
      .replaceAll('saldo_mail_web', web)
      .replaceAll('mail_api', ns),
  )
  await db.admin.query(`grant ${web} to saldo_api`)
})
afterAll(() => db?.drop())

it('guarda PKCE por sesión, consume una sola vez y exige el retorno antes de conservar tokens', async () => {
  const p = pending()
  await run('save', p)
  expect(await run('consume', { state: 'x'.repeat(43) })).toBeNull()
  await expect(run('persist', grant())).rejects.toThrow('Invalid mail authorization')
  expect(await run('consume', { state: p.state })).toEqual(p)
  expect(await run('consume', { state: p.state })).toBeNull()
  await run('persist', grant())
  expect(await run('status')).toMatchObject({ connected: true })
  expect(await run('read')).toMatchObject({ refreshToken: 'synthetic-refresh' })
  await expect(run('persist', grant())).rejects.toThrow('Invalid mail authorization')
})
it('otros propietarios y sesiones no consumen el retorno ni leen la autorización', async () => {
  await run('save', pending())
  expect(
    await run('consume', { state: 's'.repeat(43) }, { ...proof(), subject: other, session: otherSession }),
  ).toBeNull()
  expect(await run('read', {}, { ...proof(), subject: other, session: otherSession })).toBeNull()
  await expect(run('read', {}, { ...proof(), session: otherSession })).rejects.toThrow('Invalid mail session')
  await expect(run('read', {}, { ...proof(), aal: 'aal1' })).rejects.toThrow('Invalid mail session')
  await expect(run('read', {}, { ...proof(), expiresAt: 1700000000 })).rejects.toThrow('Invalid mail session')
})
it('revocar una sesión o el vínculo impide leer tokens aun con un JWT pendiente de expirar', async () => {
  await platform("update auth.sessions set not_after=now()-interval '1 second' where id=$1", [session])
  await expect(run('read')).rejects.toThrow('Invalid mail session')
  await platform('update auth.sessions set not_after=null where id=$1', [session])
  await db.admin.query('update private.identity_links set revoked_at=now() where subject=$1', [other])
  await expect(run('read', {}, { ...proof(), subject: other, session: otherSession })).rejects.toThrow(
    'Invalid mail session',
  )
})
it('serializa consumos simultáneos y desconecta eliminando únicamente sus secretos', async () => {
  await run('save', pending())
  const second = await db.connect()
  const results = await Promise.all([
    run('consume', { state: 's'.repeat(43) }),
    run('consume', { state: 's'.repeat(43) }, proof(), second),
  ])
  expect(results.filter(Boolean)).toHaveLength(1)
  await run('persist', grant())
  await db.admin.query("insert into vault.secrets(secret) values('synthetic-unrelated')")
  await run('disconnect')
  expect(await run('status')).toEqual({ connected: false, connectedAt: null })
  expect(await run('read')).toBeNull()
  expect((await db.admin.query('select secret from vault.secrets')).rows).toEqual([{ secret: 'synthetic-unrelated' }])
})
it('renueva una sola vez con lectores concurrentes y conserva el refresh nuevo antes de entregar acceso', async () => {
  await run('save', pending())
  await run('consume', { state: 's'.repeat(43) })
  await run('persist', { ...grant(), expiresAt: Date.now() + 10000 })
  let renewals = 0
  const config = {
    clientId: subject,
    clientSecret: 'synthetic-client-secret',
    callback: 'https://saldo.example.test/fuentes/outlook/retorno',
  }
  const send = (async () => {
    renewals++
    return Response.json({
      access_token: 'synthetic-renewed',
      refresh_token: 'synthetic-next',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'https://graph.microsoft.com/Mail.Read',
    })
  }) as typeof fetch
  const second = await db.connect()
  const store = (connection: typeof db.api) =>
    new PostgresOutlookStore(
      {
        query: async (text: string, values?: unknown[]) => {
          if (text === 'begin') {
            const result = await connection.query('begin')
            await connection.query(`set local role ${web}`)
            return result
          }
          return connection.query(text.replaceAll('mail_api.', `${ns}.`), values)
        },
      } as never,
      proof(),
    )
  expect(await Promise.all([store(db.api).accessToken(config, send), store(second).accessToken(config, send)])).toEqual(
    ['synthetic-renewed', 'synthetic-renewed'],
  )
  expect(renewals).toBe(1)
  expect(await run('read')).toMatchObject({ refreshToken: 'synthetic-next' })
})
it('el rol web no lee tablas, Auth, otros secretos ni ejecuta comandos financieros; Data API no ejecuta custodia', async () => {
  const result = await db.admin.query(
    `select
    has_table_privilege($1,'vault.secrets','SELECT') a,
    has_table_privilege($1,'auth.sessions','SELECT') b,
    has_table_privilege($1,'public.accounts','SELECT') c,
    has_table_privilege($1,'${ns}.authorizations','SELECT') d,
    has_function_privilege($1,'public.open_account(jsonb)','EXECUTE') e,
    has_function_privilege('authenticated','${ns}.execute(jsonb,text,jsonb)','EXECUTE') f,
    has_function_privilege('anon','${ns}.execute(jsonb,text,jsonb)','EXECUTE') g,
    has_function_privilege('service_role','${ns}.execute(jsonb,text,jsonb)','EXECUTE') h,
    pg_has_role($1,$2,'MEMBER') i`,
    [web, custodian],
  )
  expect(Object.values(result.rows[0])).toEqual(Array(9).fill(false))
})
it('el adaptador no propaga errores SQL con secretos a Next', async () => {
  const store = new PostgresOutlookStore(
    {
      query: async () => {
        throw new Error('synthetic-private-sql-body')
      },
    } as never,
    proof(),
  )
  await expect(store.status()).rejects.toThrow('No fue posible autorizar la fuente Outlook')
})
