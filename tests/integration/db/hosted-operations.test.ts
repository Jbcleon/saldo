import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { BACKUP_SCHEMA_VERSION } from '@/infrastructure/db/backup'
import { BACKUP_JOB_GUARD } from '@/infrastructure/db/hosted-operations'
import { createDatabase, schemaVersion, type TestDatabase } from './harness'

let db: TestDatabase
const suffix = randomUUID().replaceAll('-', '').slice(0, 10),
  ns = `backup_api_${suffix}`,
  custodian = `saldo_backup_custodian_${suffix}`,
  operator = `saldo_backup_operator_${suffix}`,
  reader = `saldo_backup_reader_${suffix}`
const adapt = (sql: string) =>
  sql
    .replaceAll('backup_api', ns)
    .replaceAll('saldo_backup_custodian', custodian)
    .replaceAll('saldo_backup_operator', operator)
    .replaceAll('saldo_backup_reader', reader)
let first: Awaited<ReturnType<TestDatabase['connect']>>, second: Awaited<ReturnType<TestDatabase['connect']>>
const claim = async (client = first) => (await client.query(`select ${ns}.claim_job() accepted`)).rows[0].accepted
beforeAll(async () => {
  db = await createDatabase()
  await db.admin.query(`create role ${custodian} nologin noinherit;create role ${operator} nologin noinherit;create role ${reader} nologin noinherit;
  grant ${custodian} to current_user with inherit false,set true;
  create schema ${ns};revoke all on schema ${ns} from public;grant usage on schema ${ns} to ${operator},${custodian};
  create table ${ns}.configuration(singleton boolean primary key check(singleton));insert into ${ns}.configuration values(true);
  revoke all on ${ns}.configuration from public;grant select on ${ns}.configuration to ${custodian};`)
  await db.admin.query(adapt(BACKUP_JOB_GUARD))
  await db.admin.query(`grant ${operator} to saldo_api`)
  first = await db.connect()
  second = await db.connect()
  await first.query(`set role ${operator}`)
  await second.query(`set role ${operator}`)
})
afterAll(() => db?.drop())
it('guardia cerrada por defecto incluso con configuración administrativa existente', async () => {
  expect(await claim()).toBe(false)
  expect((await db.admin.query(`select last_slot from ${ns}.job_clock`)).rows[0].last_slot).toBeNull()
})
it('dos invocaciones concurrentes obtienen un único turno por franja de ocho horas', async () => {
  await db.admin.query(`update ${ns}.job_clock set enabled=true`)
  const results = await Promise.all([claim(first), claim(second)])
  expect(results.sort()).toEqual([false, true])
  expect(await claim()).toBe(false)
})
it('una franja anterior permite un nuevo intento y no se libera en un fallo del proceso', async () => {
  await db.admin.query(`update ${ns}.job_clock set last_slot=last_slot-1`)
  expect(await claim()).toBe(true)
  expect(await claim()).toBe(false)
})
it('operador sin lectura o escritura de la guardia; API y otras identidades sin ejecución', async () => {
  const { rows } = await db.admin.query(
    `select has_table_privilege($1,$2,'SELECT') r,has_table_privilege($1,$2,'UPDATE') w,
 has_function_privilege($1,$3,'EXECUTE') op,has_function_privilege('anon',$3,'EXECUTE') anon,
 has_function_privilege('authenticated',$3,'EXECUTE') authenticated,has_function_privilege('service_role',$3,'EXECUTE') service`,
    [operator, `${ns}.job_clock`, `${ns}.claim_job()`],
  )
  expect(rows[0]).toEqual({ r: false, w: false, op: true, anon: false, authenticated: false, service: false })
})

it('el snapshot publicado corresponde a la última migración versionada', () => {
  expect(BACKUP_SCHEMA_VERSION).toBe(schemaVersion())
})

it('actualiza la versión del snapshot sin cambiar el formato ni conceder nuevos accesos', async () => {
  const versionSql = readFileSync(new URL(`../../../db/migrations/${BACKUP_SCHEMA_VERSION}`, import.meta.url), 'utf8')
  await db.admin.query('begin')
  try {
    await db.admin.query(`
      create function ${ns}.snapshot() returns jsonb language sql stable set search_path = ''
      as $$ select jsonb_build_object('schema', '20261228030000_statement_corrections.sql', 'tables', '[]'::jsonb) $$;
      grant ${reader}, ${operator} to current_user with inherit false, set true;
      grant usage, create on schema ${ns} to ${reader};
      revoke all on function ${ns}.snapshot() from public;
      grant execute on function ${ns}.snapshot() to ${operator};
      alter function ${ns}.snapshot() owner to ${reader};
      revoke create on schema ${ns} from ${reader};
    `)
    await db.admin.query(adapt(versionSql))
    await db.admin.query(`set local role ${operator}`)
    const { rows } = await db.admin.query(`select ${ns}.snapshot() as snapshot,
      has_function_privilege('authenticated', '${ns}.snapshot()', 'execute') as authenticated,
      has_function_privilege('${operator}', '${ns}.snapshot()', 'execute') as operator,
      has_schema_privilege('${reader}', '${ns}', 'create') as can_create`)
    expect(rows[0]).toEqual({
      snapshot: { schema: BACKUP_SCHEMA_VERSION, tables: [] },
      authenticated: false,
      operator: true,
      can_create: false,
    })
  } finally {
    await db.admin.query('rollback')
  }
})
