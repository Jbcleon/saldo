import { afterAll, beforeAll, expect, it } from 'vitest'
import { CANDIDATE_ACCESS, CANDIDATE_SETUP_ACCESS } from '@/infrastructure/db/candidate-access'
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

it('la preparación opcional habilita solo alta vacía y lectura de estado, sin registro público ni comandos financieros', async () => {
  const target = await createDatabase()
  try {
    await expect(target.admin.query(CANDIDATE_SETUP_ACCESS)).rejects.toThrow('cierre candidato')
    await target.admin.query(CANDIDATE_ACCESS)
    await target.admin.query(CANDIDATE_SETUP_ACCESS)
    const { rows } = await target.admin.query(
      `select proname from pg_proc where pronamespace='public'::regnamespace and has_function_privilege('authenticated',oid,'EXECUTE') order by proname`,
    )
    expect(rows.map((r) => r.proname)).toEqual(['initialize_space', 'read_space', 'require_space_mfa'])
    for (const role of ['anon', 'service_role']) {
      const { rows } = await target.admin.query(
        `select count(*)::int n from pg_proc where pronamespace in ('public'::regnamespace,'private'::regnamespace) and has_function_privilege($1,oid,'EXECUTE')`,
        [role],
      )
      expect(rows[0].n).toBe(0)
    }
    expect((await target.admin.query('select count(*)::int n from public.owners')).rows[0].n).toBe(0)
  } finally {
    await target.drop()
  }
})
