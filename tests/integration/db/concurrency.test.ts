import { afterAll, beforeAll, expect, it } from 'vitest'
import { type AccountId, money } from '@/contracts'
import {
  asSession,
  clpSingle,
  createDatabase,
  manual,
  openAccount,
  post,
  prepare,
  quote,
  refund,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

const WORKERS = 12
const ANA = user('auth-ana')

let db: TestDatabase
let ledgers: ReturnType<TestDatabase['ledger']>[]
let bank: AccountId
let savings: AccountId
let dollars: AccountId

beforeAll(async () => {
  db = await createDatabase()
  await db.provision('auth-ana')
  ledgers = await Promise.all(Array.from({ length: WORKERS }, async () => db.ledger(ANA, await db.connect())))
  bank = await openAccount(db.ledger(ANA), 'checking', 'CLP')
  savings = await openAccount(db.ledger(ANA), 'savings', 'CLP')
  dollars = await openAccount(db.ledger(ANA), 'checking', 'USD')
})
afterAll(() => db.drop())

const parallel = <T>(run: (ledger: (typeof ledgers)[number], index: number) => Promise<T>) =>
  Promise.all(ledgers.map(run))
const move = (from: AccountId, to: AccountId, minor: bigint) =>
  transfer('own_transfer', [from, money('CLP', minor)], [to, money('CLP', minor)])
const expense = (minor: bigint) => clpSingle('expense', bank, minor)
const prepared = async (operation: Parameters<typeof prepare>[1]) => unwrap(await prepare(db.ledger(ANA), operation))
/** Recalcula y reintenta con la misma clave, como debe hacer la aplicación cuando el saldo cambió. */
const persist = async (ledger: (typeof ledgers)[number], operation: Parameters<typeof prepare>[1]) => {
  for (;;) {
    const result = await post(ledger, operation)
    if (result.ok || result.error.code !== 'stale_position') return result
  }
}
const minorOf = async (id: AccountId) => {
  const { accounts } = unwrap(
    await db.ledger(ANA).operationBasis({ accountIds: [id], quotesOn: '2026-01-15', relatedEntryId: null }),
  )
  return BigInt(accounts[0]?.quantity.minor ?? 'x')
}
const codes = (results: { ok: boolean; error?: { code: string } }[]) =>
  results.map((result) => (result.ok ? 'ok' : result.error?.code)).sort()

it('transferencias cruzadas simultáneas: ninguna se pierde, sin bloqueos mutuos y conservando el total', async () => {
  const results = await parallel((ledger, i) =>
    persist(ledger, i % 2 === 0 ? move(bank, savings, 100n) : move(savings, bank, 40n)),
  )
  const entries = new Set(results.map((result) => unwrap(result).entryId))
  expect(entries.size).toBe(WORKERS)
  const moved = BigInt(WORKERS / 2) * 60n
  expect([await minorOf(bank), await minorOf(savings)]).toEqual([-moved, moved])
})

it('el mismo comando enviado a la vez se registra una sola vez y todos reciben el mismo resultado', async () => {
  const before = await minorOf(bank)
  const request = await prepared(expense(700n))
  const results = (await parallel((ledger) => ledger.post(request))).map(unwrap)
  expect(new Set(results.map(({ entryId }) => entryId)).size).toBe(1)
  expect(results.filter(({ outcome }) => outcome === 'created')).toHaveLength(1)
  expect(await minorOf(bank)).toBe(before - 700n)
})

it('la misma clave con contenidos distintos a la vez: gana uno y el resto es un conflicto', async () => {
  const idempotency = manual()
  const requests = await Promise.all(
    ledgers.map((ledger, i) => prepare(ledger, { ...expense(BigInt(i + 1)), idempotency })),
  )
  const results = await parallel((ledger, i) => ledger.post(unwrap(requests[i] as (typeof requests)[number])))
  expect(codes(results)).toEqual([...Array(WORKERS - 1).fill('idempotency_conflict'), 'ok'])
})

it('operaciones calculadas con el mismo saldo: solo una es válida', async () => {
  const buy = await prepared(
    transfer('own_transfer', [bank, money('CLP', 90_000n)], [dollars, money('USD', 10_000n)], [quote('USD', '900')]),
  )
  const results = await parallel((ledger) => ledger.post({ ...buy, idempotency: manual() }))
  expect(codes(results)).toEqual(['ok', ...Array(WORKERS - 1).fill('stale_position')])
  expect(await minorOf(dollars)).toBe(10_000n)
})

it('devoluciones simultáneas no superan el gasto', async () => {
  const { entryId } = unwrap(await post(db.ledger(ANA), expense(1_000n)))
  const back = await prepared(refund(bank, money('CLP', 600n), entryId))
  const results = await parallel((ledger) => ledger.post({ ...back, idempotency: manual() }))
  expect(codes(results)).toEqual(['ok', ...Array(WORKERS - 1).fill('stale_position')])
})

it('un asiento se revierte una sola vez', async () => {
  const before = await minorOf(bank)
  const { entryId } = unwrap(await post(db.ledger(ANA), expense(5_000n)))
  const results = await parallel((ledger) =>
    ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'Duplicado' }),
  )
  expect(codes(results)).toEqual([...Array(WORKERS - 1).fill('already_reversed'), 'ok'])
  expect(await minorOf(bank)).toBe(before)
})

it('un fallo posterior en la misma transacción deshace el comando completo', async () => {
  const client = await db.connect()
  const before = await minorOf(bank)
  const request = await prepared(expense(9_000n))
  const attempt = asSession(client, ANA, async () => {
    const { rows } = await client.query('select public.post_journal_entry($1::jsonb) as result', [request])
    expect(rows[0].result.outcome).toBe('created')
    await client.query('select 1 / 0')
  })
  await expect(attempt).rejects.toThrow(/division by zero/)
  expect(await minorOf(bank)).toBe(before)
  // La clave quedó libre: el reintento crea el asiento.
  expect(unwrap(await db.ledger(ANA).post(request)).outcome).toBe('created')
})

it('los comandos de un propietario no bloquean a los de otro', async () => {
  await db.provision('auth-beto')
  const holder = await db.connect()
  const request = await prepared(expense(1n))
  const open = asSession(holder, ANA, async () => {
    await holder.query('select public.post_journal_entry($1::jsonb)', [request])
    // Con el bloqueo de Ana tomado, Beto termina antes de que Ana confirme.
    await openAccount(db.ledger(user('auth-beto')), 'cash', 'CLP')
  })
  await expect(open).resolves.toBeUndefined()
})

it('exige una instantánea por sentencia', async () => {
  const client = await db.connect()
  await client.query("set default_transaction_isolation = 'repeatable read'")
  const request = await prepared(expense(1n))
  expect(await db.ledger(ANA, client).post(request)).toEqual({ ok: false, error: { code: 'unavailable' } })
})

it('la misma operación enviada a revisión a la vez queda una sola vez', async () => {
  const request = { operation: expense(1n), reason: 'fx_missing' }
  const results = (await parallel((ledger) => ledger.enqueue(request))).map(unwrap)
  expect(new Set(results.map(({ reviewId }) => reviewId)).size).toBe(1)
  expect(results.filter(({ outcome }) => outcome === 'created')).toHaveLength(1)
})
