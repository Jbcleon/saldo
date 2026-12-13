import { afterAll, beforeAll, expect, it } from 'vitest'
import { openAccount } from '@/application/accounts'
import { readCards, recordInstallmentPurchase, recordStatement, setCardTerms } from '@/application/cards'
import { readCommitments } from '@/application/commitments'
import { reverseEntry } from '@/application/entries'
import { recordOperation } from '@/application/record-operation'
import { fail, money } from '@/contracts'
import { nextOnDay } from '@/domain/credit/calendar'
import { createDatabase, manual, type TestDatabase, unwrap } from '../db/harness'
import { daysAgo, OPENED_ON, operationOf, sessionFor, TODAY } from './support'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
})
afterAll(() => db.drop())

const clp = (minor: bigint) => money('CLP', minor)
const value = (minor: bigint) => ({ value: clp(minor) })
const CLOSING = daysAgo(10)
const dayOf = (date: string) => Number(date.slice(8))

async function setup(subject: string) {
  const session = await sessionFor(db, subject)
  const account = async (productKind: 'checking' | 'credit_card', balance: bigint) =>
    unwrap(
      await openAccount(
        {
          idempotency: manual(),
          name: `${productKind} sintética`,
          institution: null,
          productKind,
          unit: 'CLP',
          openedOn: OPENED_ON,
          openingBalance: clp(balance),
          fxQuotes: [],
        },
        session,
      ),
    ).accountId
  const checking = await account('checking', 1_000_000n)
  const card = await account('credit_card', 0n)
  const summary = async () => {
    const [only] = unwrap(await readCards(card, session))
    if (only === undefined) throw new Error('falta la tarjeta')
    return only
  }
  return { session, checking, card, summary }
}

const purchaseOn = (card: Awaited<ReturnType<typeof setup>>['card'], minor: bigint, on: string) => {
  const operation = operationOf({ type: 'expense', accountId: card, amount: clp(minor) }, on)
  if (operation.type !== 'expense') throw new Error('se esperaba un gasto')
  return operation
}

it('cuotas, estado de cuenta y pago parcial reparten la deuda sin crear gastos', async () => {
  const { session, checking, card, summary } = await setup('tarjeta-completa')
  // Sin condiciones, lo que depende del emisor es desconocido.
  expect(await summary()).toMatchObject({ terms: null, available: { state: 'unknown' }, nextClosingOn: null })
  const terms = {
    idempotency: manual(),
    accountId: card,
    effectiveFrom: OPENED_ON,
    creditLimit: clp(1_000_000n),
    closingDay: dayOf(CLOSING),
    dueDay: dayOf(daysAgo(-5)),
  }
  expect(unwrap(await setCardTerms(terms, session)).outcome).toBe('created')
  expect(unwrap(await setCardTerms(terms, session)).outcome).toBe('replayed')
  expect(await setCardTerms({ ...terms, closingDay: null }, session)).toMatchObject(fail('idempotency_conflict'))

  const installments = {
    operation: purchaseOn(card, 300_000n, daysAgo(20)),
    splits: [],
    count: 3,
    firstClosingOn: CLOSING,
  }
  const bought = unwrap(await recordInstallmentPurchase(installments, session))
  expect(bought).toMatchObject({ state: 'posted', installments: { ok: true, value: { outcome: 'created' } } })
  expect(unwrap(await recordInstallmentPurchase(installments, session))).toMatchObject({
    posted: { outcome: 'replayed' },
    installments: { ok: true, value: { outcome: 'replayed' } },
  })
  unwrap(await recordOperation(purchaseOn(card, 45_000n, daysAgo(15)), session))

  const statement = {
    idempotency: manual(),
    accountId: card,
    closingOn: CLOSING,
    dueOn: daysAgo(-5),
    total: clp(145_000n),
    minimum: clp(15_000n),
  }
  expect(unwrap(await recordStatement(statement, session)).outcome).toBe('created')
  expect(unwrap(await recordStatement(statement, session)).outcome).toBe('replayed')
  // La primera cuota y la compra al contado: lo que informó el emisor coincide con lo registrado.
  expect((await summary()).statement).toMatchObject({ state: 'unpaid', difference: { state: 'known', ...value(0n) } })

  const payment = operationOf({
    type: 'debt_payment',
    fromAccountId: checking,
    toAccountId: card,
    amountOut: clp(100_000n),
    amountIn: clp(100_000n),
    fee: null,
  })
  const paid = unwrap(await recordOperation(payment, session))
  unwrap(await recordOperation(purchaseOn(card, 60_000n, TODAY), session))
  expect(await summary()).toMatchObject({
    debt: { state: 'known', ...value(305_000n) },
    available: { state: 'estimated', ...value(695_000n) },
    statement: { state: 'partially_paid', paid: clp(100_000n), outstanding: clp(45_000n) },
    nextClosingOn: nextOnDay(CLOSING, dayOf(CLOSING)),
    billed: value(45_000n),
    next: value(160_000n),
    future: value(100_000n),
    upcoming: [{ total: clp(100_000n) }, { total: clp(100_000n) }],
  })
  const commitments = unwrap(await readCommitments(12, session))
  expect(commitments.items.map(({ kind, amount }) => [kind, amount.state === 'unknown' ? null : amount.value])).toEqual(
    [
      ['statement', clp(45_000n)],
      ['next_statement', clp(160_000n)],
      ['installments', clp(100_000n)],
    ],
  )
  expect(commitments).toMatchObject({
    undated: [],
    unscheduled: [],
    totals: [{ unit: 'CLP', amount: value(305_000n) }],
  })

  // Un gasto por el total y el de hoy: ni las cuotas, ni el estado de cuenta, ni el pago suman gastos.
  const { items } = unwrap(
    await session.reader.movements({
      ...{ accountId: card, status: null, from: null, to: null, search: null, cursor: null, limit: 100 },
    }),
  )
  expect(items.filter(({ kind }) => kind === 'expense').map(({ amount }) => amount.minor)).toEqual([
    '-60000',
    '-45000',
    '-300000',
  ])

  // Un pago revertido deja de contar: el estado de cuenta vuelve a estar impago.
  if (paid.state !== 'posted') throw new Error('se esperaba un asiento')
  const reversal = { idempotency: manual(), entryId: paid.posted.entryId, reversedOn: TODAY, reason: 'Pago rechazado' }
  unwrap(await reverseEntry(reversal, session))
  expect(await summary()).toMatchObject({
    debt: value(405_000n),
    statement: { state: 'unpaid', paid: clp(0n) },
    billed: value(145_000n),
    next: value(160_000n),
    future: value(100_000n),
  })
})

it('corregir un estado de cuenta o revertir una compra en cuotas actualiza la situación', async () => {
  const { session, card, summary } = await setup('tarjeta-corregida')
  const operation = purchaseOn(card, 100n, daysAgo(20))
  const bought = unwrap(
    await recordInstallmentPurchase({ operation, splits: [], count: 3, firstClosingOn: CLOSING }, session),
  )
  if (bought.state !== 'posted') throw new Error('se esperaba un asiento')
  const statement = (total: bigint) =>
    recordStatement(
      {
        idempotency: manual(),
        accountId: card,
        closingOn: CLOSING,
        dueOn: daysAgo(-5),
        total: clp(total),
        minimum: null,
      },
      session,
    )
  unwrap(await statement(40n))
  unwrap(await statement(34n))
  const { statement: current, upcoming } = await summary()
  expect(current).toMatchObject({ total: clp(34n), difference: value(0n) })
  expect(upcoming.map(({ total }) => total.minor)).toEqual(['33', '33'])

  const { entryId } = bought.posted
  unwrap(await reverseEntry({ idempotency: manual(), entryId, reversedOn: TODAY, reason: 'Compra anulada' }, session))
  expect(await summary()).toMatchObject({ debt: value(0n), upcoming: [] })
  const plan = { idempotency: manual(), entryId, count: 2, interest: 'none' as const, firstClosingOn: CLOSING }
  expect(await session.cards.setInstallmentPlan(plan)).toMatchObject(fail('already_reversed'))
})

it('una cuenta que no es tarjeta, o es ajena, no se puede leer ni configurar como tarjeta', async () => {
  const { session, checking, card } = await setup('tarjeta-propia')
  const other = await sessionFor(db, 'tarjeta-ajena')
  expect(await readCards(checking, session)).toMatchObject(fail('not_found'))
  expect(await readCards(card, other)).toMatchObject(fail('not_found'))
  expect(await readCards(null, other)).toEqual({ ok: true, value: [] })
  const terms = { idempotency: manual(), effectiveFrom: TODAY, creditLimit: null, closingDay: 5, dueDay: 20 }
  expect(await setCardTerms({ ...terms, accountId: checking }, session)).toMatchObject(fail('invalid_input'))
  expect((await setCardTerms({ ...terms, accountId: card }, other)).ok).toBe(false)
})
