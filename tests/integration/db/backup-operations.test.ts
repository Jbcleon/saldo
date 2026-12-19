import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { backupAccessPlan } from '@/infrastructure/db/backup-access'
import { backupOperationsPlan } from '@/infrastructure/db/backup-operations'
import { createDatabase, schemaVersion, type TestDatabase } from './harness'

let db: TestDatabase
let owner: string, other: string
const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const reader = `saldo_backup_reader_${suffix}`,
  operator = `saldo_backup_operator_${suffix}`,
  custodian = `saldo_backup_custodian_${suffix}`,
  ns = `backup_api_${suffix}`
const replace = (sql: string) =>
  sql
    .replaceAll('saldo_backup_reader', reader)
    .replaceAll('saldo_backup_operator', operator)
    .replaceAll('saldo_backup_custodian', custodian)
    .replaceAll('backup_api', ns)
beforeAll(async () => {
  db = await createDatabase()
  owner = await db.provision('synthetic-backup-owner')
  other = await db.provision('synthetic-other-owner')
  await db.admin.query(replace(backupAccessPlan(schemaVersion(), 'owned')))
  // Doble sintético de la API Vault; ningún token real ni dependencia de extensiones externas.
  await db.admin.query(`create schema vault; create table vault.secrets(id uuid primary key,secret text); create view vault.decrypted_secrets as select id,secret as decrypted_secret from vault.secrets;
 create function vault.update_secret(secret_id uuid,new_secret text default null,new_name text default null,new_description text default null,new_key_id uuid default null) returns void language sql security definer set search_path='' as $$update vault.secrets set secret=new_secret where id=secret_id$$;
 revoke all on schema vault from public; revoke all on vault.secrets,vault.decrypted_secrets from public; revoke all on function vault.update_secret(uuid,text,text,text,uuid) from public;`)
  await db.admin.query(replace(backupOperationsPlan(schemaVersion(), 'owned')))
  await db.admin.query(
    `insert into vault.secrets values('00000000-0000-4000-8000-000000000001','synthetic-old');insert into vault.secrets values('00000000-0000-4000-8000-000000000002','synthetic-unrelated');insert into ${ns}.configuration(owner_id,namespace,client_id,token_id,public_key_sha256) values('${owner}','preview','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001',repeat('a',64));grant ${operator} to saldo_api`,
  )
})
afterAll(async () => {
  await db?.drop()
})
async function run(sql: string, values?: unknown[]) {
  await db.api.query('begin')
  await db.api.query(`set local role ${operator}`)
  try {
    const result = await db.api.query(sql, values)
    await db.api.query('commit')
    return result
  } catch (error) {
    await db.api.query('rollback')
    throw error
  }
}
it('renueva solo la autorización configurada sin entregar otros secretos ni escritura financiera', async () => {
  const configuration = (await run(`select ${ns}.configuration() c`)).rows[0].c
  expect(configuration.authorization.refreshToken).toBe('synthetic-old')
  expect(JSON.stringify(configuration)).not.toContain('synthetic-unrelated')
  await run(`select ${ns}.rotate_authorization($1)`, ['synthetic-rotated'])
  expect((await run(`select ${ns}.configuration() c`)).rows[0].c.authorization.refreshToken).toBe('synthetic-rotated')
  expect(
    (await db.admin.query("select secret from vault.secrets where id='00000000-0000-4000-8000-000000000002'")).rows[0]
      .secret,
  ).toBe('synthetic-unrelated')
  const { rows } = await db.admin.query(
    `select has_table_privilege($1,'vault.secrets','SELECT') s,has_table_privilege($1,'${ns}.configuration','UPDATE') c,has_table_privilege($1,'public.accounts','SELECT') a,has_function_privilege($1,'public.open_account(jsonb)','EXECUTE') w`,
    [operator],
  )
  expect(Object.values(rows[0])).toEqual([false, false, false, false])
})
it('registra metadatos acotados con reloj del servidor y rechaza contenido no previsto', async () => {
  const before = Date.now()
  await run(`select ${ns}.record($1::jsonb)`, [
    JSON.stringify({ at: '2099-01-01', status: 'failure', name: null, reason: 'backup_failed' }),
  ])
  const record = (await db.admin.query(`select at,status from ${ns}.executions`)).rows[0]
  expect(record.status).toBe('failure')
  expect(record.at.getTime()).toBeGreaterThanOrEqual(before - 1000)
  expect(record.at.getTime()).toBeLessThanOrEqual(Date.now() + 1000)
  await expect(
    run(`select ${ns}.record($1::jsonb)`, [
      JSON.stringify({ status: 'failure', reason: 'backup_failed', token: 'synthetic-private' }),
    ]),
  ).rejects.toThrow('Invalid backup outcome')
})
it('usuarios financieros no ejecutan la configuración de operaciones', async () => {
  const grants = await db.admin.query(
    `select has_function_privilege('anon','${ns}.snapshot()','EXECUTE') a,has_function_privilege('authenticated','${ns}.snapshot()','EXECUTE') b,has_function_privilege('service_role','${ns}.snapshot()','EXECUTE') c,has_function_privilege($1,'${ns}.snapshot()','EXECUTE') d`,
    [operator],
  )
  expect(Object.values(grants.rows[0])).toEqual([false, false, false, true])
  await db.api.query('begin')
  await db.api.query('set local role authenticated')
  try {
    await expect(db.api.query(`select ${ns}.configuration()`)).rejects.toThrow('permission denied')
  } finally {
    await db.api.query('rollback')
  }
})

it('el respaldo operativo contiene solo el propietario fijado y se restaura sin otros usuarios', async () => {
  const { restoreData } = await import('@/infrastructure/db/backup')
  const target = await createDatabase()
  try {
    const snapshot = (await run(`select ${ns}.snapshot() as snapshot`)).rows[0].snapshot
    await restoreData(target.admin, snapshot, schemaVersion())
    const owners = (await target.admin.query('select id from public.owners')).rows.map((row) => row.id)
    expect(owners).toEqual([owner])
    expect(owners).not.toContain(other)
    expect(
      (await target.admin.query('select subject from private.identity_links')).rows.map((row) => row.subject),
    ).toEqual(['synthetic-backup-owner'])
  } finally {
    await target.drop()
  }
})

it('RLS del lector solo permite al propietario fijado, incluso fuera de snapshot', async () => {
  await db.admin.query('begin')
  try {
    await db.admin.query(`set local role ${reader}`)
    expect((await db.admin.query('select id from public.owners')).rows.map((r) => r.id)).toEqual([owner])
    const ids = (await db.admin.query('select distinct owner_id from public.accounts')).rows.map((r) => r.owner_id)
    expect(ids).toEqual([owner])
    expect(ids).not.toContain(other)
  } finally {
    await db.admin.query('rollback')
  }
})
it('sin configuración el lector no ve ninguna fila privada y el operador no puede asumir ese rol', async () => {
  expect(
    (await db.admin.query("select pg_has_role($1,$2,'MEMBER') as member", [operator, reader])).rows[0].member,
  ).toBe(false)
  await db.admin.query('begin')
  try {
    await db.admin.query(`delete from ${ns}.configuration`)
    await db.admin.query(`set local role ${reader}`)
    expect((await db.admin.query('select id from public.owners')).rows).toEqual([])
    expect((await db.admin.query('select id from public.accounts')).rows).toEqual([])
  } finally {
    await db.admin.query('rollback')
  }
})
