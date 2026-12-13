import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { recordOperation } from '@/application/record-operation'
import { type AccountId, money, type RecordOperation } from '@/contracts'
import {
  asSession,
  clpSingle,
  createDatabase,
  manual,
  openAccount,
  post,
  prepare,
  quote,
  single,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

const ANA = user('auth-ana')
let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let bank: AccountId
let dollars: AccountId
let spend: RecordOperation
beforeAll(async () => {
  db = await createDatabase()
  await db.provision('auth-ana')
  ledger = db.ledger(ANA)
  bank = await openAccount(ledger, 'checking', 'CLP')
  dollars = await openAccount(ledger, 'checking', 'USD')
})
beforeEach(() => {
  spend = single('expense', dollars, money('USD', 100n))
})
afterAll(() => db.drop())

const record = (operation: RecordOperation) => recordOperation(operation, { reader: ledger, ledger, review: ledger })
const count = async (table: string) =>
  Number((await db.admin.query(`select count(*)::int as n from ${table}`)).rows[0].n)
const recordedQuery = ({ idempotency, occurredOn, postedOn, description, ...intent }: RecordOperation) => ({
  idempotency,
  occurredOn,
  postedOn,
  description,
  intent,
})
const conflict = { ok: false, error: { code: 'idempotency_conflict' } }

it('sin cotización, la operación completa queda en revisión y el ledger no cambia', async () => {
  const before = [await count('public.journal_entries'), await count('private.commands')]
  const queued = unwrap(await record(spend))
  if (queued.state !== 'needs_review') throw new Error('debía quedar en revisión')
  expect(queued.review.outcome).toBe('created')
  expect([await count('public.journal_entries'), await count('private.commands')]).toEqual(before)

  const { rows } = await asSession(db.api, ANA, () =>
    db.api.query('select operation, reason from public.reviews where id = $1', [queued.review.reviewId]),
  )
  expect(rows).toEqual([{ operation: spend, reason: 'fx_missing USD/CLP' }])
  expect(unwrap(await record(spend))).toEqual({
    state: 'needs_review',
    review: { outcome: 'replayed', reviewId: queued.review.reviewId },
  })
})

it('la misma clave con otro contenido es un conflicto', async () => {
  unwrap(await ledger.enqueue({ operation: spend, reason: 'fx_missing' }))
  const other = { ...spend, description: 'Otro comercio' }
  expect(await ledger.enqueue({ operation: other, reason: 'fx_missing' })).toEqual(conflict)
  // El motivo lo redacta la aplicación y puede cambiar entre versiones: no es parte de lo que pidió el usuario.
  expect(unwrap(await ledger.enqueue({ operation: spend, reason: 'otro motivo' })).outcome).toBe('replayed')
})

it('con la evidencia, la misma clave se confirma y ya no vuelve a revisión', async () => {
  unwrap(await ledger.enqueue({ operation: spend, reason: 'fx_missing' }))
  const complete = { ...spend, fxQuotes: [quote('USD', '900')] }
  const posted = unwrap(await record(complete))
  if (posted.state !== 'posted') throw new Error('debía confirmarse')
  expect(posted.posted.outcome).toBe('created')
  expect(await ledger.enqueue({ operation: complete, reason: 'fx_missing' })).toEqual(conflict)
})

it('rechaza operaciones mal formadas que no pasaron por los contratos', async () => {
  const send = async (operation: object, reason: unknown = 'fx_missing') =>
    (await db.rpc(ANA).rpc('enqueue_review', { request: { operation, reason } })).error?.message
  expect(await send({ ...spend, amount: money('USD', -1n) })).toBe('invalid_input')
  expect(await send({ ...spend, occurredOn: '2026-02-30' })).toBe('invalid_input')
  expect(await send({ ...spend, ownerId: 'x' })).toBe('invalid_input')
  expect(await send({ ...spend, description: '' })).toBe('invalid_input')
  expect(await send(spend, '')).toBe('invalid_input')
  expect(await send({ ...spend, accountId: '00000000-0000-4000-8000-000000000000' })).toBe('not_found')
})

it('una operación ya registrada se encuentra por su clave y contenido', async () => {
  const operation = clpSingle('expense', bank, 500n)
  expect(unwrap(await ledger.recorded(recordedQuery(operation)))).toBeNull()
  const { entryId } = unwrap(await post(ledger, operation))
  expect(unwrap(await ledger.recorded(recordedQuery(operation)))).toEqual({ outcome: 'replayed', entryId })
  expect(await ledger.enqueue({ operation, reason: 'fx_missing' })).toEqual(conflict)
  const other = { ...operation, amount: money('CLP', 501n) } as RecordOperation
  expect(await ledger.recorded(recordedQuery(other))).toEqual(conflict)
  // La clave también la puede haber usado otro comando.
  const idempotency = manual()
  unwrap(await ledger.reverse({ idempotency, entryId, reversedOn: '2026-02-01', reason: 'Error' }))
  expect(await ledger.recorded(recordedQuery({ ...operation, idempotency }))).toEqual(conflict)
  expect(await db.ledger(user('auth-ajeno')).recorded(recordedQuery(operation))).toMatchObject({
    error: { code: 'unauthenticated' },
  })
})

it('repetir una operación tras perder la respuesta no la duplica, aunque los saldos hayan cambiado', async () => {
  const buy = transfer(
    'own_transfer',
    [bank, money('CLP', 90_000n)],
    [dollars, money('USD', 10_000n)],
    [quote('USD', '900')],
  )
  const first = unwrap(await record(buy))
  unwrap(await record({ ...buy, idempotency: manual() }))
  if (first.state !== 'posted') throw new Error('debía confirmarse')
  expect(unwrap(await record(buy))).toEqual({
    state: 'posted',
    posted: { outcome: 'replayed', entryId: first.posted.entryId },
  })
})

describe('resolución', () => {
  const invalid = { ok: false, error: { code: 'invalid_input' } }
  const resolved = { ok: false, error: { code: 'already_resolved' } }
  const queue = async (operation: RecordOperation, reason = 'fx_missing') =>
    unwrap(await ledger.enqueue({ operation, reason })).reviewId
  const statusOf = async (id: string) => unwrap(await ledger.reviews.get(id)).status
  const confirmation = async (operation: RecordOperation) => unwrap(await prepare(ledger, operation))

  it('confirmar registra la operación completada con su clave original, una sola vez', async () => {
    const reviewId = await queue(spend)
    expect(unwrap(await ledger.reviews.get(reviewId))).toMatchObject({
      id: reviewId,
      operation: spend,
      reason: 'fx_missing',
      status: 'pending',
      accountName: 'checking USD',
      counterAccountName: null,
    })
    const complete = { ...spend, fxQuotes: [quote('USD', '900')] }
    const entry = await confirmation(complete)
    const first = unwrap(await ledger.resolve({ action: 'confirm', reviewId, entry }))
    expect(first).toMatchObject({ outcome: 'created', reviewId })
    expect(await statusOf(reviewId)).toBe('confirmed')

    const entries = await count('public.journal_entries')
    const again = await ledger.resolve({ action: 'confirm', reviewId, entry: await confirmation(complete) })
    expect(unwrap(again)).toEqual({ ...first, outcome: 'replayed' })
    const other = await confirmation({ ...complete, fxQuotes: [quote('USD', '901')] })
    expect(await ledger.resolve({ action: 'confirm', reviewId, entry: other })).toEqual(conflict)
    expect(await ledger.resolve({ action: 'dismiss', reviewId, note: null })).toEqual(resolved)
    expect(await count('public.journal_entries')).toBe(entries)
  })

  it('confirmar exige la clave de la revisión y las reglas del ledger', async () => {
    const operation = clpSingle('expense', bank, 70n)
    const reviewId = await queue(operation)
    const entry = await confirmation({ ...operation, idempotency: manual() })
    expect(await ledger.resolve({ action: 'confirm', reviewId, entry })).toEqual(invalid)
    const stale = await confirmation(operation)
    unwrap(await post(ledger, clpSingle('expense', bank, 1n)))
    expect(await ledger.resolve({ action: 'confirm', reviewId, entry: stale })).toMatchObject({
      error: { code: 'stale_position' },
    })
    expect(await statusOf(reviewId)).toBe('pending')
  })

  it('descartar no escribe en el ledger y se puede repetir', async () => {
    const reviewId = await queue(spend)
    const before = [await count('public.journal_entries'), await count('private.commands')]
    const dismiss = (note: string | null) => ledger.resolve({ action: 'dismiss', reviewId, note })
    expect(unwrap(await dismiss('Era duplicada'))).toEqual({ outcome: 'created', reviewId, entryId: null })
    expect(unwrap(await dismiss(null))).toEqual({ outcome: 'replayed', reviewId, entryId: null })
    expect(await statusOf(reviewId)).toBe('dismissed')
    const entry = await confirmation({ ...spend, fxQuotes: [quote('USD', '900')] })
    expect(await ledger.resolve({ action: 'confirm', reviewId, entry })).toEqual(resolved)
    expect([await count('public.journal_entries'), await count('private.commands')]).toEqual(before)
    const { rows } = await db.admin.query(
      `select detail from public.audit_events where entity_id = $1 and action = 'resolve_review'`,
      [reviewId],
    )
    expect(rows).toEqual([{ detail: { action: 'dismiss' } }])
  })

  it('una operación registrada por otra vía con la misma clave también cierra su revisión', async () => {
    const operation = clpSingle('expense', bank, 80n)
    const reviewId = await queue(operation)
    unwrap(await post(ledger, operation))
    expect(await statusOf(reviewId)).toBe('confirmed')
    // Si la clave la usó otro comando, la operación no se registró: sigue pendiente y solo se puede descartar.
    const taken = clpSingle('expense', bank, 90n)
    const stuck = await queue(taken)
    const { entryId } = unwrap(await post(ledger, clpSingle('expense', bank, 5n)))
    unwrap(await ledger.reverse({ idempotency: taken.idempotency, entryId, reversedOn: '2026-02-01', reason: 'Error' }))
    expect(await statusOf(stuck)).toBe('pending')
    expect(await ledger.resolve({ action: 'confirm', reviewId: stuck, entry: await confirmation(taken) })).toEqual(
      conflict,
    )
    unwrap(await ledger.resolve({ action: 'dismiss', reviewId: stuck, note: null }))
  })

  it('enviadas a la vez, confirmar y descartar no se cumplen las dos', async () => {
    const ledgers = await Promise.all(Array.from({ length: 6 }, async () => db.ledger(ANA, await db.connect())))
    for (let round = 0; round < 4; round++) {
      const operation = clpSingle('expense', bank, BigInt(1_000 + round))
      const reviewId = await queue(operation)
      const entry = await confirmation(operation)
      const results = await Promise.all(
        ledgers.map((each, i) =>
          each.resolve(
            i % 2 === 0 ? { action: 'confirm', reviewId, entry } : { action: 'dismiss', reviewId, note: null },
          ),
        ),
      )
      const status = await statusOf(reviewId)
      const losers = results.filter((_, i) => (i % 2 === 0) !== (status === 'confirmed'))
      expect(losers).toEqual(Array(3).fill(resolved))
      expect(results.filter((result) => result.ok && result.value.outcome === 'created')).toHaveLength(1)
    }
  })

  it('rechaza solicitudes mal formadas que no pasaron por los contratos', async () => {
    const reviewId = await queue(clpSingle('expense', bank, 1n))
    const send = async (request: unknown) => (await db.rpc(ANA).rpc('resolve_review', { request })).error?.message
    expect(await send({ action: 'borrar', reviewId, note: null })).toBe('invalid_input')
    expect(await send({ action: 'dismiss', reviewId })).toBe('invalid_input')
    expect(await send({ action: 'dismiss', reviewId, note: '' })).toBe('invalid_input')
    expect(await send({ action: 'dismiss', reviewId, note: null, entry: {} })).toBe('invalid_input')
    expect(await send({ action: 'confirm', reviewId, entry: {} })).toBe('invalid_input')
    expect(await send({ action: 'dismiss', reviewId: bank, note: null })).toBe('not_found')
    expect(await statusOf(reviewId)).toBe('pending')
  })
})

it('la cola entrega solo pendientes, paginadas, de la más reciente a la más antigua', async () => {
  const subject = 'auth-cola'
  await db.provision(subject)
  const own = db.ledger(user(subject))
  const [from, to] = [await openAccount(own, 'checking', 'CLP'), await openAccount(own, 'credit_card', 'CLP')]
  const ids: string[] = []
  for (let i = 1; i <= 5; i++) {
    const amount = money('CLP', BigInt(i))
    const operation = transfer('debt_payment', [from, amount], [to, amount])
    ids.unshift(unwrap(await own.enqueue({ operation, reason: 'publication_gap' })).reviewId)
  }
  const page = async (cursor: string | null, limit = 2) => unwrap(await own.reviews.list({ cursor, limit }))
  const first = await page(null)
  expect(first.items.map(({ id }) => id)).toEqual(ids.slice(0, 2))
  expect(first.items[0]).toMatchObject({ accountName: 'checking CLP', counterAccountName: 'credit_card CLP' })
  // Resolver la última entregada no mueve el cursor.
  unwrap(await own.resolve({ action: 'dismiss', reviewId: ids[1] as string, note: null }))
  unwrap(await own.resolve({ action: 'dismiss', reviewId: ids[3] as string, note: null }))
  expect(await page(first.nextCursor)).toMatchObject({ items: [{ id: ids[2] }, { id: ids[4] }], nextCursor: null })
  expect(unwrap(await own.overviewBasis()).reviewCount).toBe(3)
  for (const cursor of ['x', '00000000-0000-4000-8000-000000000000'])
    expect(await own.reviews.list({ cursor, limit: 2 })).toMatchObject({ error: { code: 'invalid_input' } })
})
