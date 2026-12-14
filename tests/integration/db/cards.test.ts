import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readCards } from '@/application/cards'
import { type AccountId, type EntryId, money, type RecordOperation } from '@/contracts'
import {
  asSession,
  clpSingle,
  createDatabase,
  DAY,
  manual,
  openAccount,
  post,
  quote,
  refund,
  single,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let subject: string
let bank: AccountId
let card: AccountId
beforeAll(async () => {
  db = await createDatabase()
})
beforeEach(async () => {
  subject = randomUUID()
  await db.provision(subject)
  ledger = db.ledger(user(subject))
  bank = await openAccount(ledger, 'checking', 'CLP')
  card = await openAccount(ledger, 'credit_card', 'CLP')
})
// Al terminar se comprueba que todo lo aceptado se pueda restaurar.
afterAll(() => db.drop())

const code = (value: string) => ({ ok: false, error: { code: value } })
const clp = (minor: bigint) => money('CLP', minor)
const usd = (minor: bigint) => money('USD', minor)
const terms = (changes = {}) => ({
  ...{ idempotency: manual(), accountId: card, effectiveFrom: '2026-01-01' },
  ...{ creditLimit: clp(500_000n), closingDay: 20, dueDay: 5 },
  ...changes,
})
const statement = (changes = {}) => ({
  ...{ idempotency: manual(), accountId: card, closingOn: '2026-01-20', dueOn: '2026-02-05' },
  ...{ total: clp(10_000n), minimum: clp(1_000n) },
  ...changes,
})
const plan = (entryId: EntryId, changes = {}) => ({
  ...{ idempotency: manual(), entryId, count: 3, interest: 'none' as const, firstClosingOn: '2026-02-20' },
  ...changes,
})
const basis = async (accountId: AccountId = card) => {
  const [read] = unwrap(await ledger.cards.basis({ accountId }))
  if (read === undefined) throw new Error('falta la tarjeta')
  return read
}
const on = (postedOn: string, operation: RecordOperation): RecordOperation => ({ ...operation, postedOn })
const buy = async (minor: bigint, postedOn = '2026-01-16') =>
  unwrap(await post(ledger, on(postedOn, clpSingle('expense', card, minor)))).entryId
const pay = async (minor: bigint, postedOn: string) =>
  unwrap(await post(ledger, on(postedOn, transfer('debt_payment', [bank, clp(minor)], [card, clp(minor)])))).entryId
const reverse = async (entryId: EntryId, reversedOn: string) =>
  unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn, reason: 'Error' }))
const raw = async (name: string, request: object) => (await db.rpc(user(subject)).rpc(name, { request })).error?.message

it('sin datos del emisor todo es desconocido y solo se leen tarjetas', async () => {
  expect(await basis()).toMatchObject({
    account: { accountId: card, productKind: 'credit_card', version: 0 },
    ...{ name: 'credit_card CLP', terms: null, statement: null, sinceClosing: null, plans: [] },
  })
  expect(await ledger.cards.basis({ accountId: bank })).toEqual(code('not_found'))
  const second = await openAccount(ledger, 'credit_card', 'USD')
  const all = unwrap(await ledger.cards.basis({ accountId: null }))
  expect(all.map(({ account }) => account.accountId)).toEqual([card, second])
})

describe('condiciones', () => {
  it('rige la versión más reciente que ya llegó y el historial se conserva', async () => {
    const first = terms()
    expect(unwrap(await ledger.cards.setTerms(first))).toEqual({ outcome: 'created', accountId: card })
    expect(unwrap(await ledger.cards.setTerms(first)).outcome).toBe('replayed')
    expect(await ledger.cards.setTerms({ ...first, closingDay: 21 })).toEqual(code('idempotency_conflict'))
    const current = { effectiveFrom: '2026-02-01', creditLimit: clp(600_000n), closingDay: 25, dueDay: null }
    unwrap(await ledger.cards.setTerms(terms({ ...current, closingDay: 24 })))
    unwrap(await ledger.cards.setTerms(terms(current)))
    // Registrada después, pero rige desde antes; la otra todavía no llega.
    unwrap(await ledger.cards.setTerms(terms({ effectiveFrom: '2026-01-15', creditLimit: null })))
    unwrap(await ledger.cards.setTerms(terms({ effectiveFrom: '2999-01-01' })))
    expect((await basis()).terms).toEqual(current)
    const { rows } = await db.admin.query('select count(*)::int as n from public.card_terms where account_id = $1', [
      card,
    ])
    expect(rows[0].n).toBe(5)
  })

  it('solo en tarjetas abiertas y en su unidad', async () => {
    expect(await ledger.cards.setTerms(terms({ accountId: bank }))).toEqual(code('invalid_input'))
    expect(await ledger.cards.setTerms(terms({ creditLimit: usd(1n) }))).toEqual(code('unit_mismatch'))
    for (const wrong of [{ closingDay: 0 }, { closingDay: 32 }, { dueDay: '5' }, { creditLimit: clp(-1n) }, { x: 1 }])
      expect(await raw('set_card_terms', terms(wrong))).toBe('invalid_input')
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: card, closedOn: '2026-03-01' }))
    expect(await ledger.cards.setTerms(terms())).toEqual(code('account_closed'))
    unwrap(await ledger.cards.recordStatement(statement({ total: clp(0n), minimum: null })))
  })
})

describe('estados de cuenta', () => {
  it('rige el cierre más reciente y, en la misma fecha, la última corrección', async () => {
    const request = statement()
    const { statementId } = unwrap(await ledger.cards.recordStatement(request))
    expect(unwrap(await ledger.cards.recordStatement(request))).toEqual({ outcome: 'replayed', statementId })
    const corrected = unwrap(await ledger.cards.recordStatement(statement({ total: clp(12_000n) })))
    unwrap(await ledger.cards.recordStatement(statement({ closingOn: '2025-12-20', dueOn: '2026-01-05' })))
    expect((await basis()).statement).toEqual({
      ...{ id: corrected.statementId, closingOn: '2026-01-20', dueOn: '2026-02-05' },
      ...{ total: clp(12_000n), minimum: clp(1_000n) },
    })
  })

  it('rechaza lo que no es de la tarjeta o no es coherente', async () => {
    expect(await ledger.cards.recordStatement(statement({ accountId: bank }))).toEqual(code('invalid_input'))
    const dollars = { total: usd(2n), minimum: null }
    expect(await ledger.cards.recordStatement(statement(dollars))).toEqual(code('unit_mismatch'))
    for (const wrong of [{ dueOn: '2026-01-20' }, { minimum: clp(10_001n) }, { total: clp(-1n), minimum: null }])
      expect(await raw('record_statement', statement(wrong))).toBe('invalid_input')
    expect((await basis()).statement).toBeNull()
  })

  it('reparte por fecha de contabilización y no cuenta los pagos revertidos', async () => {
    await buy(10_000n, '2026-01-20')
    await buy(3_000n, '2026-01-21')
    const paid = await pay(1_000n, '2026-01-20')
    await pay(4_000n, '2026-01-21')
    const mistaken = await pay(500n, '2026-01-25')
    unwrap(await ledger.cards.recordStatement(statement()))
    const since = async () => (await basis()).sinceClosing
    const onClosing = [{ entryId: paid, amount: clp(1_000n), answer: null }]
    expect(await since()).toEqual({ quantityAtClosing: clp(-9_000n), payments: clp(4_500n), onClosing })
    await reverse(mistaken, '2026-01-26')
    expect(await since()).toEqual({ quantityAtClosing: clp(-9_000n), payments: clp(4_000n), onClosing })
    // Una reversión cuenta en su propia fecha: lo que había al cierre no cambia.
    await reverse(await buy(700n, '2026-01-18'), '2026-01-27')
    expect(await since()).toEqual({ quantityAtClosing: clp(-9_700n), payments: clp(4_000n), onClosing })
    // Una devolución abona, pero no es un pago.
    const back = refund(card, clp(200n), await buy(200n, '2026-01-19'))
    unwrap(await post(ledger, on('2026-01-28', back)))
    expect(await since()).toEqual({ quantityAtClosing: clp(-9_900n), payments: clp(4_000n), onClosing })
  })

  it('un pago del día del cierre espera respuesta, rige la última y no cambia la deuda', async () => {
    await buy(10_000n, '2026-01-20')
    const entryId = await pay(4_000n, '2026-01-20')
    const answer = (given: 'included' | 'excluded' | null, id = entryId) =>
      ledger.cards.answerClosingPayment({ idempotency: manual(), entryId: id, answer: given })
    // Sin un estado de cuenta que cierre ese día no hay nada que responder.
    expect(await answer('excluded')).toEqual(code('invalid_input'))
    unwrap(await ledger.cards.recordStatement(statement()))
    const before = (await basis()).account
    const seen = async () => {
      const [summary] = unwrap(await readCards(card, ledger))
      return { answers: (await basis()).sinceClosing?.onClosing, billed: summary?.billed }
    }
    const payment = { entryId, amount: clp(4_000n) }
    const estimated = { state: 'estimated', value: clp(10_000n), reasons: ['pending_review'] }
    expect(await seen()).toEqual({ answers: [{ ...payment, answer: null }], billed: estimated })
    const request = { idempotency: manual(), entryId, answer: 'excluded' as const }
    expect(unwrap(await ledger.cards.answerClosingPayment(request))).toEqual({ outcome: 'created', entryId })
    expect(unwrap(await ledger.cards.answerClosingPayment(request)).outcome).toBe('replayed')
    const known = (value: bigint) => ({ state: 'known', value: clp(value) })
    expect(await seen()).toEqual({ answers: [{ ...payment, answer: 'excluded' }], billed: known(6_000n) })
    unwrap(await answer('included'))
    expect(await seen()).toEqual({ answers: [{ ...payment, answer: 'included' }], billed: known(10_000n) })
    unwrap(await answer(null))
    expect(await seen()).toEqual({ answers: [{ ...payment, answer: null }], billed: estimated })
    expect((await basis()).account).toEqual(before)

    for (const other of [await buy(1n, '2026-01-20'), await pay(1n, '2026-01-21')])
      expect(await answer('included', other)).toEqual(code('invalid_input'))
    expect(await answer('included', randomUUID() as EntryId)).toEqual(code('not_found'))
    expect(await raw('answer_closing_payment', { ...request, idempotency: manual(), answer: 'quizás' })).toBe(
      'invalid_input',
    )
    await reverse(entryId, '2026-01-22')
    expect(await answer('included')).toEqual(code('already_reversed'))
    expect((await seen()).answers).toEqual([])
  })

  it('corregir el total del estado de cuenta vuelve a preguntar por el pago; corregir lo demás, no', async () => {
    await buy(10_000n, '2026-01-20')
    const entryId = await pay(4_000n, '2026-01-20')
    const correct = async (changes = {}) => unwrap(await ledger.cards.recordStatement(statement(changes)))
    const reply = async (answer: 'included' | 'excluded') =>
      unwrap(await ledger.cards.answerClosingPayment({ idempotency: manual(), entryId, answer }))
    const answer = async () => (await basis()).sinceClosing?.onClosing[0]?.answer
    await correct({ total: clp(9_000n) })
    await correct()
    await reply('excluded')
    await correct({ dueOn: '2026-02-07', minimum: null })
    await correct({ closingOn: '2025-12-20', dueOn: '2026-01-05', total: clp(1_000n) })
    expect(await answer()).toBe('excluded')
    await correct({ total: clp(6_000n) })
    expect(await answer()).toBeNull()
    const [summary] = unwrap(await readCards(card, ledger))
    expect(summary?.billed).toEqual({ state: 'estimated', value: clp(6_000n), reasons: ['pending_review'] })
    // Con el total que había al responder, la respuesta vuelve a valer.
    await correct()
    expect(await answer()).toBe('excluded')
    await correct({ total: clp(6_000n) })
    await reply('included')
    expect(await answer()).toBe('included')
    const { rows } = await db.admin.query(
      'select answer from public.closing_payment_answers where entry_id = $1 order by version',
      [entryId],
    )
    expect(rows.map((row) => row.answer)).toEqual(['excluded', 'included'])
  })

  it('la respuesta se compara con el estado de cuenta de ese cierre, aunque el último registrado sea de otro', async () => {
    await buy(10_000n, '2026-01-20')
    const entryId = await pay(4_000n, '2026-01-20')
    unwrap(await ledger.cards.recordStatement(statement()))
    const earlier = { closingOn: '2025-12-20', dueOn: '2026-01-05' }
    unwrap(await ledger.cards.recordStatement(statement({ ...earlier, total: clp(1_000n) })))
    unwrap(await ledger.cards.answerClosingPayment({ idempotency: manual(), entryId, answer: 'excluded' }))
    const answer = async () => (await basis()).sinceClosing?.onClosing[0]?.answer
    expect(await answer()).toBe('excluded')
    unwrap(await ledger.cards.recordStatement(statement({ ...earlier, total: clp(2_000n) })))
    expect(await answer()).toBe('excluded')
  })

  it('un pago del día del cierre en otra moneda aparece una vez, aunque tenga diferencia de cambio', async () => {
    const visa = await openAccount(ledger, 'credit_card', 'USD')
    unwrap(await post(ledger, single('expense', visa, usd(10_000n), [quote('USD', '900')])))
    const settle = transfer('debt_payment', [bank, clp(38_000n)], [visa, usd(4_000n)], [quote('USD', '950')])
    const { entryId } = unwrap(await post(ledger, on('2026-01-20', settle)))
    unwrap(await ledger.cards.recordStatement(statement({ accountId: visa, total: usd(10_000n), minimum: null })))
    expect((await basis(visa)).sinceClosing).toEqual({
      ...{ quantityAtClosing: usd(-6_000n), payments: usd(0n) },
      onClosing: [{ entryId, amount: usd(4_000n), answer: null }],
    })
    unwrap(await ledger.cards.answerClosingPayment({ idempotency: manual(), entryId, answer: 'excluded' }))
    const all = unwrap(await readCards(null, ledger))
    expect(all.find(({ accountId }) => accountId === visa)?.billed).toEqual({ state: 'known', value: usd(6_000n) })
  })
})

it.each([
  ['set_card_terms', 'creditLimit', terms],
  ['record_statement', 'total', statement],
  ['record_statement', 'minimum', statement],
] as const)('%s admite una sola escritura de cada importe: %s', async (name, field, build) => {
  const request = build()
  const send = (text: string) =>
    asSession(db.api, user(subject), () => db.api.query(`select public.${name}($1::jsonb)`, [text]))
  const text = JSON.stringify(request)
  const written = JSON.stringify(request[field as keyof typeof request])
  for (const scale of ['0.0', '0.000']) {
    const other = text.replace(
      `"${field}":${written}`,
      `"${field}":${written.replace('"scale":0', `"scale":${scale}`)}`,
    )
    expect(other).not.toBe(text)
    await expect(send(other)).rejects.toThrow('invalid_input')
  }
  expect(await basis()).toMatchObject({ terms: null, statement: null })
  await send(text)
  await db.admin.query('select private.verify_ledger()')
})

describe('cuotas', () => {
  const plans = async () => (await basis()).plans

  it('guarda el plan vigente de la compra sin escribir asientos', async () => {
    const entryId = await buy(90_000n)
    const version = (await basis()).account.version
    const request = plan(entryId)
    expect(unwrap(await ledger.cards.setInstallmentPlan(request))).toEqual({ outcome: 'created', entryId })
    expect(unwrap(await ledger.cards.setInstallmentPlan(request)).outcome).toBe('replayed')
    unwrap(await ledger.cards.setInstallmentPlan(plan(entryId, { count: 6, firstClosingOn: '2026-01-20' })))
    expect(await plans()).toEqual([
      {
        ...{ entryId, description: 'Caso sintético', occurredOn: DAY, postedOn: '2026-01-16' },
        ...{ amount: clp(90_000n), refunded: false, count: 6, firstClosingOn: '2026-01-20' },
      },
    ])
    expect((await basis()).account.version).toBe(version)
    unwrap(await post(ledger, refund(card, clp(1_000n), entryId)))
    expect((await plans())[0]?.refunded).toBe(true)
    unwrap(await ledger.cards.setInstallmentPlan(plan(entryId, { count: 1 })))
    expect(await plans()).toEqual([])
  })

  it('solo para compras vigentes con tarjeta, desde su contabilización', async () => {
    const set = (entryId: EntryId, changes = {}) => ledger.cards.setInstallmentPlan(plan(entryId, changes))
    const cash = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
    const entryId = await buy(1_000n)
    for (const other of [cash, await pay(100n, '2026-01-16')]) expect(await set(other)).toEqual(code('invalid_input'))
    expect(await set(entryId, { firstClosingOn: '2026-01-15' })).toEqual(code('invalid_input'))
    expect(await set(randomUUID() as EntryId)).toEqual(code('not_found'))
    for (const wrong of [{ count: 0 }, { count: 61 }, { count: '3' }, { interest: 'fixed' }])
      expect(await raw('set_installment_plan', plan(entryId, wrong))).toBe('invalid_input')
    unwrap(await set(entryId))
    await reverse(entryId, '2026-01-20')
    expect(await set(entryId)).toEqual(code('already_reversed'))
    expect(await plans()).toEqual([])
  })
})

it('la situación que calcula el dominio sale de una tarjeta en dólares con estado, pago y cuotas', async () => {
  const visa = await openAccount(ledger, 'credit_card', 'USD')
  const entryId = unwrap(await post(ledger, single('expense', visa, usd(9_000n), [quote('USD', '900')]))).entryId
  unwrap(await ledger.cards.setTerms(terms({ accountId: visa, creditLimit: usd(100_000n) })))
  unwrap(await ledger.cards.setInstallmentPlan(plan(entryId, { firstClosingOn: '2026-01-20' })))
  unwrap(await ledger.cards.recordStatement(statement({ accountId: visa, total: usd(3_000n), minimum: null })))
  const settle = transfer('debt_payment', [bank, clp(9_000n)], [visa, usd(1_000n)], [quote('USD', '900')])
  unwrap(await post(ledger, on('2026-01-25', settle)))
  const [summary] = unwrap(await readCards(visa, ledger))
  expect(summary).toMatchObject({
    debt: { state: 'known', value: usd(8_000n) },
    billed: { state: 'known', value: usd(2_000n) },
    statement: { paid: usd(1_000n), outstanding: usd(2_000n), difference: { state: 'known', value: usd(0n) } },
  })
})
