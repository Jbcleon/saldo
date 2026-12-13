import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { recordOperation } from '@/application/record-operation'
import { type AccountId, money, type RecordOperation } from '@/contracts'
import {
  asSession,
  clpSingle,
  createDatabase,
  manual,
  openAccount,
  post,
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
