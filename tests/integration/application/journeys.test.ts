import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeAccount, openAccount, recordOpening } from '@/application/accounts'
import { classifyEntry } from '@/application/classify-entry'
import { entryOptions, reverseEntry } from '@/application/entries'
import { confirmReview, recordMovement, recordOperation } from '@/application/record-operation'
import {
  type AccountId,
  fail,
  type MeasuredAggregateMoney,
  type Money,
  money,
  type ProductKind,
  type UnitCode,
} from '@/contracts'
import { createDatabase, manual, type TestDatabase, unwrap } from '../db/harness'
import { OPENED_ON, operationOf, sessionFor, TODAY } from './support'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
})
// `drop` recalcula toda la historia: lo que dejaron estos recorridos tiene que poder verificarse.
afterAll(() => db.drop())

const clp = (minor: bigint) => money('CLP', minor)
const ALL = { accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 100 } as const
type Session = Awaited<ReturnType<typeof sessionFor>>

const open = async (session: Session, productKind: ProductKind, openingBalance: Money | null, unit: UnitCode = 'CLP') =>
  unwrap(
    await openAccount(
      {
        idempotency: manual(),
        name: `${productKind} ${unit}`,
        institution: 'Banco sintético',
        productKind,
        unit,
        openedOn: OPENED_ON,
        openingBalance,
        fxQuotes: [],
      },
      session,
    ),
  ).accountId

const balanceOf = async ({ reader }: Session, id: AccountId) => {
  const { balance } = unwrap(await reader.account(id)).account
  return balance.state === 'unknown' ? null : BigInt(balance.value.minor)
}
const known = (minor: bigint) => ({ state: 'known', value: { unit: 'CLP', scale: 0, minor: String(minor) } })
const minorOf = (measured: MeasuredAggregateMoney) =>
  measured.state === 'unknown' ? null : BigInt(measured.value.minor)

const post = async (session: Session, ...args: Parameters<typeof operationOf>) => {
  const outcome = unwrap(await recordOperation(operationOf(...args), session))
  if (outcome.state !== 'posted') throw new Error('se esperaba un asiento')
  return outcome.posted.entryId
}

describe('un mes en pesos', () => {
  it('ingreso, gasto clasificado, compra, traspaso, pago, devolución y reversión cuadran en el resumen', async () => {
    const session = await sessionFor(db, 'mes-en-pesos')
    const { reader, categories } = session
    const food = unwrap(await categories.create({ name: 'Comida', parentId: null })).id
    const home = unwrap(await categories.create({ name: 'Hogar', parentId: null })).id
    const checking = await open(session, 'checking', clp(1_000_000n))
    const savings = await open(session, 'savings', clp(0n))
    const card = await open(session, 'credit_card', clp(50_000n))
    expect(unwrap(await reader.overview())).toMatchObject({
      assets: known(1_000_000n),
      liabilities: known(50_000n),
      netWorth: known(950_000n),
      month: { result: known(0n) },
    })

    await post(session, { type: 'income', accountId: checking, amount: clp(800_000n) })
    const groceries = {
      operation: operationOf({ type: 'expense', accountId: checking, amount: clp(120_000n) }),
      splits: [
        { categoryId: food, amount: clp(100_000n) },
        { categoryId: home, amount: clp(20_000n) },
      ],
    }
    const recorded = unwrap(await recordMovement(groceries, session))
    if (recorded.state !== 'posted') throw new Error('se esperaba un asiento')
    expect(recorded).toMatchObject({ posted: { outcome: 'created' }, classification: { ok: true } })
    const { entryId } = recorded.posted
    // Perder la respuesta y volver a enviar el formulario completo no duplica el gasto ni su clasificación.
    expect(unwrap(await recordMovement(groceries, session))).toMatchObject({
      posted: { outcome: 'replayed', entryId },
      classification: { ok: true, value: { outcome: 'replayed' } },
    })
    const purchase = await post(session, { type: 'expense', accountId: card, amount: clp(90_000n) })
    await post(session, {
      type: 'own_transfer',
      fromAccountId: checking,
      toAccountId: savings,
      amountOut: clp(200_000n),
      amountIn: clp(200_000n),
      fee: null,
    })
    await post(session, {
      type: 'debt_payment',
      fromAccountId: checking,
      toAccountId: card,
      amountOut: clp(140_000n),
      amountIn: clp(140_000n),
      fee: null,
    })
    await post(session, {
      type: 'refund',
      accountId: checking,
      amount: clp(20_000n),
      relatedEntryId: entryId,
      historicalPortion: { amount: clp(20_000n), reference: 'Comprobante sintético' },
    })

    expect(await balanceOf(session, checking)).toBe(1_360_000n)
    expect(await balanceOf(session, savings)).toBe(200_000n)
    expect(await balanceOf(session, card)).toBe(0n)
    // Ni el traspaso ni el pago de la tarjeta son gastos.
    expect(unwrap(await reader.overview())).toMatchObject({
      today: TODAY,
      liquid: known(1_560_000n),
      netWorth: known(1_560_000n),
      liabilities: known(0n),
      month: { income: known(800_000n), expense: known(190_000n), result: known(610_000n) },
    })

    const detail = unwrap(await reader.entryDetail(entryId))
    expect(detail.splits).toHaveLength(2)
    expect(entryOptions(detail)).toEqual({ classifiable: clp(120_000n), refundable: clp(100_000n), reversible: false })
    const reversal = (id: typeof entryId) =>
      reverseEntry({ idempotency: manual(), entryId: id, reversedOn: TODAY, reason: 'Corrección sintética' }, session)
    expect(await reversal(entryId)).toMatchObject(fail('not_reversible'))
    unwrap(await reversal(purchase))
    expect(await reversal(purchase)).toMatchObject(fail('already_reversed'))
    expect(unwrap(await reader.overview()).month).toMatchObject({ expense: known(100_000n), result: known(700_000n) })
    expect(unwrap(await reader.movements({ ...ALL, status: 'reversed' })).items.map((item) => item.entryId)).toEqual([
      purchase,
    ])
  })

  it('clasificar exige sumas exactas y categorías propias vigentes', async () => {
    const session = await sessionFor(db, 'clasificacion')
    const other = await sessionFor(db, 'clasificacion-ajena')
    const foreign = unwrap(await other.categories.create({ name: 'Ajena', parentId: null })).id
    const old = unwrap(await session.categories.create({ name: 'Antigua', parentId: null })).id
    const account = await open(session, 'checking', clp(10_000n))
    const entryId = await post(session, { type: 'expense', accountId: account, amount: clp(1_000n) })
    const classify = (categoryId: typeof old, minor: bigint) =>
      classifyEntry({ idempotency: manual(), entryId, splits: [{ categoryId, amount: clp(minor) }] }, session)
    expect((await classify(old, 999n)).ok).toBe(false)
    expect(await classify(foreign, 1_000n)).toEqual(fail('not_found', 'category'))
    unwrap(await classify(old, 1_000n))
    unwrap(await session.categories.archive({ categoryId: old, archived: true }))
    unwrap(await classify(old, 1_000n))
    const another = await post(session, { type: 'expense', accountId: account, amount: clp(1_000n) })
    expect(
      await classifyEntry(
        { idempotency: manual(), entryId: another, splits: [{ categoryId: old, amount: clp(1_000n) }] },
        session,
      ),
    ).toEqual(fail('invalid_input', 'archived_category'))
  })
})

describe('vida de una cuenta', () => {
  it('se abre sin conocer su saldo, se completa, se vacía y se cierra', async () => {
    const session = await sessionFor(db, 'vida-de-cuenta')
    const { reader } = session
    const main = await open(session, 'checking', clp(100n))
    const cash = await open(session, 'cash', null)
    await post(session, { type: 'expense', accountId: cash, amount: clp(5_000n) })
    expect(await balanceOf(session, cash)).toBeNull()
    expect(unwrap(await reader.overview()).netWorth).toMatchObject({ state: 'estimated', reasons: ['opening_unknown'] })

    const closing = { idempotency: manual(), accountId: cash, closedOn: TODAY }
    expect(await closeAccount(closing, session)).toMatchObject(fail('balance_unknown'))
    const opening = { idempotency: manual(), accountId: cash, openingBalance: clp(30_000n), fxQuotes: [] }
    expect(unwrap(await recordOpening(opening, session))).toMatchObject({ outcome: 'created' })
    expect(unwrap(await recordOpening(opening, session))).toMatchObject({ outcome: 'replayed' })
    expect(await recordOpening({ ...opening, idempotency: manual() }, session)).toMatchObject(fail('already_opened'))
    expect(await balanceOf(session, cash)).toBe(25_000n)
    expect(unwrap(await reader.overview()).netWorth).toEqual(known(25_100n))

    expect(await closeAccount(closing, session)).toMatchObject(fail('balance_not_zero'))
    await post(session, {
      type: 'own_transfer',
      fromAccountId: cash,
      toAccountId: main,
      amountOut: clp(25_000n),
      amountIn: clp(25_000n),
      fee: null,
    })
    expect(unwrap(await closeAccount(closing, session))).toMatchObject({ outcome: 'created' })
    expect(unwrap(await closeAccount(closing, session))).toMatchObject({ outcome: 'replayed' })
    expect(unwrap(await reader.account(cash))).toMatchObject({ closedOn: TODAY, account: { status: 'closed' } })
    const late = operationOf({ type: 'expense', accountId: cash, amount: clp(1n) })
    expect(await recordOperation(late, session)).toMatchObject(fail('account_closed'))
    expect(unwrap(await reader.overview()).netWorth).toEqual(known(25_100n))
  })
})

describe('otras unidades y revisión', () => {
  it('abre y valoriza con las publicaciones oficiales sin que la persona las escriba', async () => {
    const session = await sessionFor(db, 'otras-unidades')
    const official = { quote: 'CLP', source: 'official', reference: 'Publicación sintética' } as const
    const usd = { ...official, base: 'USD', provider: 'bcch_fx' } as const
    const uf = { ...official, base: 'CLF', provider: 'sii_uf' } as const
    await db.publish({ ...usd, rate: '900', date: OPENED_ON })
    await db.publish({ ...uf, rate: '39000', date: OPENED_ON })
    const dollars = await open(session, 'demand', money('USD', 100_000n), 'USD')
    await open(session, 'mortgage', money('CLF', 100_000n), 'CLF')

    // Sin dólar observado aplicable a hoy, el gasto espera en revisión y no toca el saldo.
    const purchase = operationOf({ type: 'expense', accountId: dollars, amount: money('USD', 10_000n) })
    const discarded = operationOf({ type: 'expense', accountId: dollars, amount: money('USD', 500n) })
    const queued = unwrap(await recordOperation(purchase, session))
    const second = unwrap(await recordOperation(discarded, session))
    if (queued.state !== 'needs_review' || second.state !== 'needs_review') throw new Error('se esperaba revisión')
    expect(await balanceOf(session, dollars)).toBe(100_000n)
    expect(unwrap(await session.reader.overview()).reviewCount).toBe(2)
    const { reviewId } = queued.review
    expect(await confirmReview({ reviewId }, session)).toMatchObject(fail('review_required'))

    await db.publish({ ...usd, rate: '950', date: TODAY })
    await db.publish({ ...uf, rate: '40000', date: TODAY })
    const confirmed = unwrap(await confirmReview({ reviewId }, session))
    expect(confirmed.outcome).toBe('created')
    expect(unwrap(await confirmReview({ reviewId }, session))).toEqual({ ...confirmed, outcome: 'replayed' })
    // La operación original conserva su clave: volver a enviarla encuentra el mismo asiento.
    expect(unwrap(await recordOperation(purchase, session))).toEqual({
      state: 'posted',
      posted: { ...confirmed, outcome: 'replayed' },
    })
    unwrap(await session.reviews.resolve({ action: 'dismiss', reviewId: second.review.reviewId, note: null }))
    expect(await confirmReview({ reviewId: second.review.reviewId }, session)).toMatchObject(fail('already_resolved'))

    const overview = unwrap(await session.reader.overview())
    // 900 dólares a 950 y 10 UF a 40.000; el gasto de 100 dólares, a 950.
    expect(overview).toMatchObject({
      reviewCount: 0,
      assets: known(855_000n),
      liabilities: known(400_000n),
      netWorth: known(455_000n),
      fxUnrealized: known(45_000n),
      ufUnrealized: known(-10_000n),
      month: { expense: known(95_000n), fxRealized: known(5_000n) },
    })
    expect(overview.valuations).toMatchObject([
      { accountId: dollars, cost: known(810_000n), value: known(855_000n), unrealized: known(45_000n) },
      { unit: 'CLF', cost: known(390_000n), value: known(400_000n), unrealized: known(-10_000n) },
    ])
    expect(overview.quotes.map(({ quote }) => quote.rate).sort()).toEqual(['40000', '950'])
  })
})

describe('operaciones simultáneas', () => {
  it('reintenta con saldos vigentes y no pierde ni duplica ninguna', async () => {
    const session = await sessionFor(db, 'simultaneas')
    const account = await open(session, 'checking', clp(10_000n))
    const subject = { subject: 'simultaneas', role: 'authenticated' as const }
    const parallel = await Promise.all(
      [1, 2, 3].map(async () => ({ ...session, ...db.ledger(subject, await db.connect()) })),
    )
    const expense = () => operationOf({ type: 'expense', accountId: account, amount: clp(1_000n) })
    const results = await Promise.all(
      parallel.map((ledger) => recordOperation(expense(), { reader: ledger, ledger, review: ledger })),
    )
    expect(results.map((result) => result.ok && result.value.state)).toEqual(['posted', 'posted', 'posted'])
    expect(await balanceOf(session, account)).toBe(7_000n)

    const same = expense()
    const repeated = await Promise.all(
      parallel.map((ledger) => recordOperation(same, { reader: ledger, ledger, review: ledger })),
    )
    const entries = repeated.map((result) => {
      const outcome = unwrap(result)
      return outcome.state === 'posted' ? outcome.posted.entryId : null
    })
    expect(new Set(entries).size).toBe(1)
    expect(await balanceOf(session, account)).toBe(6_000n)
    expect(minorOf(unwrap(await session.reader.overview()).month.expense)).toBe(4_000n)
  })
})
