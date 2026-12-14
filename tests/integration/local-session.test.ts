import { afterAll, beforeAll, expect, it } from 'vitest'
import { money } from '@/contracts'
import { closeLocalSessions, openLocalSession } from '@/infrastructure/local/session'
import { LOCAL_SUBJECT } from '@/infrastructure/runtime'
import { clpSingle, createDatabase, manual, post, type TestDatabase, unwrap, user } from './db/harness'

let db: TestDatabase
let url: string
beforeAll(async () => {
  db = await createDatabase()
  const target = new URL(process.env.SALDO_TEST_DATABASE_URL as string)
  target.username = 'saldo_api'
  target.pathname = `/${(await db.admin.query('select current_database() as name')).rows[0].name}`
  url = target.href
})
afterAll(async () => {
  await closeLocalSessions()
  await db.drop()
})

const account = {
  name: 'Cuenta corriente',
  institution: 'Banco sintético',
  productKind: 'checking' as const,
  unit: 'CLP' as const,
  openedOn: '2026-01-01',
}

it('sin el propietario local no entrega datos vacíos', async () => {
  expect(await openLocalSession(url).reader.accounts()).toEqual({ ok: false, error: { code: 'unauthenticated' } })
})

it('lee y escribe solo como el propietario sintético, por las mismas RPC', async () => {
  await db.provision('auth-ajeno')
  await db.provision(LOCAL_SUBJECT)
  const { reader, ledger, reviews, categories, planning } = openLocalSession(url)
  const opened = await ledger.openAccount({ idempotency: manual(), account, opening: null, openingKnown: true })
  const { accountId } = unwrap(opened)
  const operation = clpSingle('income', accountId, 9_007_199_254_740_993n)
  unwrap(await post({ ...db.ledger(user(LOCAL_SUBJECT)), ...ledger }, operation))
  // Un entero que `number` no puede representar llega exacto.
  expect(unwrap(await reader.accounts())).toMatchObject([
    { id: accountId, balance: { state: 'known', value: money('CLP', 9_007_199_254_740_993n) } },
  ])
  expect(unwrap(await reader.overview())).toMatchObject({
    netWorth: { state: 'known', value: money('CLP', 9_007_199_254_740_993n) },
    reviewCount: 0,
  })
  unwrap(await reviews.enqueue({ operation: clpSingle('expense', accountId, 1n), reason: 'fx_missing' }))
  expect(unwrap(await reviews.list({ cursor: null, limit: 10 })).items).toHaveLength(1)
  unwrap(await categories.create({ name: 'Comida', parentId: null }))
  expect(await categories.create({ name: 'comida', parentId: null })).toEqual({
    ok: false,
    error: { code: 'duplicated_name' },
  })
  const goal = { name: 'Vacaciones', target: null, targetOn: null, covers: null }
  const { goalId } = unwrap(await planning.saveGoal({ idempotency: manual(), goalId: null, ...goal }))
  const amount = money('CLP', 1n)
  unwrap(await planning.setReserve({ idempotency: manual(), goalId, accountId, amount }))
  expect(unwrap(await planning.basis()).goals).toEqual([
    { id: goalId, ...goal, status: 'active', closedOn: null, reserves: [{ accountId, amount }] },
  ])
  expect(unwrap(await db.ledger(user('auth-ajeno')).accounts())).toEqual([])
})

it('un error deshace la transacción y la conexión queda limpia para la siguiente llamada', async () => {
  const { reader, categories } = openLocalSession(url)
  for (let i = 0; i < 12; i++) {
    expect((await categories.create({ name: 'COMIDA', parentId: null })).ok).toBe(false)
    expect((await reader.accounts()).ok).toBe(true)
  }
  const { rows } = await db.admin.query(
    `select count(*)::int as stuck from pg_stat_activity
     where datname = current_database() and usename = 'saldo_api' and state like 'idle in transaction%'`,
  )
  expect(rows[0].stuck).toBe(0)
})

it('llamadas simultáneas no comparten transacción', async () => {
  const { reader } = openLocalSession(url)
  const results = await Promise.all(Array.from({ length: 20 }, () => reader.accounts()))
  expect(new Set(results.map((result) => JSON.stringify(result))).size).toBe(1)
  expect(results[0]?.ok).toBe(true)
})
