import { afterAll, beforeAll, expect, it } from 'vitest'
import { CANDIDATE_ACCESS } from '@/infrastructure/db/candidate-access'
import { createDatabase, type TestDatabase } from './harness'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
  await db.admin.query(CANDIDATE_ACCESS)
})
afterAll(async () => {
  await db?.drop()
})
it('cierra comandos financieros y alta por API, conservando únicamente la preparación de MFA', async () => {
  const { rows } = await db.admin.query(
    `select has_function_privilege('authenticated','public.initialize_space(jsonb)','execute') a,has_function_privilege('authenticated','private.initialize_space(jsonb)','execute') b,has_function_privilege('authenticated','public.open_account(jsonb)','execute') c,has_function_privilege('authenticated','public.require_space_mfa(jsonb)','execute') d`,
  )
  expect(Object.values(rows[0])).toEqual([false, false, false, true])
  expect((await db.admin.query('select count(*)::text n from public.owners')).rows[0].n).toBe('0')
  await db.api.query('begin')
  await db.api.query('set local role authenticated')
  try {
    await expect(
      db.api.query(`select public.initialize_space('{"baseUnit":"CLP","initialCategories":true}'::jsonb)`),
    ).rejects.toThrow('permission denied')
  } finally {
    await db.api.query('rollback')
  }
})
it('no aplica el cierre candidato sobre un espacio que ya tiene datos', async () => {
  const occupied = await createDatabase()
  try {
    await occupied.provision('synthetic-existing-owner')
    await expect(occupied.admin.query(CANDIDATE_ACCESS)).rejects.toThrow('destino candidato debe estar vacío')
  } finally {
    await occupied.drop()
  }
})
