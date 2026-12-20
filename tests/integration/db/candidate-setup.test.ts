import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { CANDIDATE_ACCESS, CANDIDATE_SETUP_ACCESS } from '@/infrastructure/db/candidate-access'
import { SUPABASE_ACCESS_GUARD } from '@/infrastructure/supabase/migrations'
import { createDatabase, type TestDatabase } from './harness'

let db: TestDatabase
const subject = randomUUID(),
  session = randomUUID()
async function rpc(aal: 'aal1' | 'aal2', name: 'initialize_space' | 'read_space') {
  await db.api.query('begin')
  try {
    await db.api.query('set local role authenticated')
    await db.api.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: subject, session_id: session, aal, role: 'authenticated' }),
    ])
    const request = name === 'initialize_space' ? { baseUnit: 'CLP', initialCategories: false } : {}
    const { rows } = await db.api.query(`select public.${name}($1::jsonb) result`, [JSON.stringify(request)])
    await db.api.query('commit')
    return rows[0].result
  } catch (error) {
    await db.api.query('rollback')
    throw error
  }
}
beforeAll(async () => {
  db = await createDatabase(undefined, 'supabase')
  await db.admin.query('reset session authorization')
  try {
    await db.admin.query(`create table auth.sessions(id uuid primary key,user_id uuid not null,not_after timestamptz);
      create table auth.mfa_factors(id uuid primary key,user_id uuid not null,status text not null);
      create function auth.jwt() returns jsonb language sql stable set search_path='' as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;`)
    await db.admin.query(SUPABASE_ACCESS_GUARD)
    await db.admin.query('grant select on auth.sessions,auth.mfa_factors to saldo_migrator')
    await db.admin.query('insert into auth.sessions(id,user_id) values($1,$2)', [session, subject])
  } finally {
    await db.admin.query('set session authorization saldo_migrator')
  }
  await db.admin.query(CANDIDATE_ACCESS)
  await db.admin.query(CANDIDATE_SETUP_ACCESS)
})
afterAll(() => db?.drop())
it('el alta candidata falla con AAL1 sin dejar propietario ni cuentas parciales', async () => {
  expect(await rpc('aal1', 'read_space')).toEqual({ state: 'uninitialized' })
  await expect(rpc('aal1', 'initialize_space')).rejects.toThrow('unauthenticated')
  expect((await db.admin.query('select count(*)::int n from public.owners')).rows[0].n).toBe(0)
})
it('AAL2 crea solo el espacio vacío y conserva los comandos financieros cerrados incluso por API', async () => {
  expect(await rpc('aal2', 'initialize_space')).toEqual({
    state: 'ready',
    baseUnit: 'CLP',
    timezone: 'America/Santiago',
    mfaRequired: true,
  })
  await expect(rpc('aal1', 'read_space')).rejects.toThrow('unauthenticated')
  expect(
    (await db.admin.query('select count(*)::int n from public.accounts where system_role is null')).rows[0].n,
  ).toBe(0)
  expect((await db.admin.query('select count(*)::int n from public.journal_entries')).rows[0].n).toBe(0)
  const { rows } =
    await db.admin.query(`select has_function_privilege('authenticated','public.open_account(jsonb)','EXECUTE') a,
    has_function_privilege('authenticated','public.receive_import(jsonb)','EXECUTE') b,
    has_function_privilege('authenticated','public.export_space(jsonb)','EXECUTE') c`)
  expect(Object.values(rows[0])).toEqual([false, false, false])
  await expect(db.admin.query(CANDIDATE_SETUP_ACCESS)).rejects.toThrow('candidato vacío')
})
