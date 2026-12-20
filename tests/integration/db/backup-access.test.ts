import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { exportData, restoreData } from '@/infrastructure/db/backup'
import { backupAccessPlan } from '@/infrastructure/db/backup-access'
import { openSealedBackup, sealBackup } from '@/infrastructure/db/sealed-backup'
import { createDatabase, schemaVersion, type TestDatabase } from './harness'

let db: TestDatabase, restored: TestDatabase
const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const reader = `saldo_backup_reader_${suffix}`,
  operator = `saldo_backup_operator_${suffix}`
const namespace = `backup_api_${suffix}`
beforeAll(async () => {
  db = await createDatabase()
  restored = await createDatabase()
  const a = await db.provision('backup-test-a'),
    b = await db.provision('backup-test-b', 'USD')
  await db.admin.query('insert into public.space_preferences(owner_id) values($1),($2)', [a, b])
  // Roles distintos por ejecución: no altera roles o evidencias de otra suite.
  await db.admin.query(
    backupAccessPlan(schemaVersion())
      .replaceAll('saldo_backup_reader', reader)
      .replaceAll('saldo_backup_operator', operator)
      .replaceAll('backup_api', namespace),
  )
  await db.admin.query(`grant ${operator} to saldo_api`)
})
afterAll(async () => {
  await db?.drop()
  await restored?.drop()
})

it('el operador solo obtiene una snapshot completa; el sello se recupera en otro PostgreSQL vacío', async () => {
  await db.api.query('begin')
  await db.api.query(`set local role ${operator}`)
  let snapshot: string
  try {
    snapshot = (await db.api.query(`select ${namespace}.snapshot() as data`)).rows[0].data
  } finally {
    await db.api.query('rollback')
  }
  const expected = await exportData(db.admin, schemaVersion())
  const [actualHeader, ...actualTables] = snapshot.split('\n'),
    [expectedHeader, ...expectedTables] = expected.split('\n')
  expect(JSON.parse(actualHeader ?? '')).toEqual(JSON.parse(expectedHeader ?? ''))
  expect(actualTables).toEqual(expectedTables)
  const pair = generateKeyPairSync('rsa', { modulusLength: 3072 })
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const plain = openSealedBackup(sealBackup(snapshot, publicPem), pair.privateKey)
  await restoreData(restored.admin, plain, schemaVersion())
  expect(await exportData(restored.admin, schemaVersion())).toBe(expected)
  expect((await restored.admin.query('select count(*)::text n from public.space_preferences')).rows[0].n).toBe('2')
})

it('el operador carece de lectura directa, comandos financieros y funciones de Auth', async () => {
  const { rows } = await db.admin.query(
    `select
    has_table_privilege($1,'public.accounts','SELECT') as reads,
    has_table_privilege($1,'private.identity_links','SELECT') as identities,
    has_function_privilege($1,'public.open_account(jsonb)','EXECUTE') as writes,
    has_function_privilege($1,'private.provision_owner(text,text,text)','EXECUTE') as provisions,
    has_schema_privilege($1,'auth','CREATE') as changes_auth`,
    [operator],
  )
  expect(Object.values(rows[0])).toEqual(Array(5).fill(false))
  const roles = await db.admin.query(
    'select rolcanlogin,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolinherit from pg_roles where rolname=any($1)',
    [[reader, operator]],
  )
  for (const row of roles.rows) expect(Object.values(row)).toEqual(Array(6).fill(false))
  await db.api.query('begin')
  await db.api.query('set local role authenticated')
  try {
    await expect(db.api.query(`select ${namespace}.snapshot()`)).rejects.toThrow('permission denied')
  } finally {
    await db.api.query('rollback')
  }
})
