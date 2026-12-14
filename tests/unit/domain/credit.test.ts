import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  type CardBasis,
  CardBasisSchema,
  type CardSummary,
  CardSummarySchema,
  type ClosingPayment,
  type MeasuredMoney,
  money,
  type PlannedPurchase,
} from '@/contracts'
import { cardSummary, firstClosing, installmentsOf } from '@/domain/credit'
import { addDays, monthsAfter, nextOnDay } from '@/domain/credit/calendar'
import { codeOf, entryId, expectOk, idOf } from './support'

const clp = (minor: bigint) => money('CLP', minor)
const known = (minor: bigint): MeasuredMoney => ({ state: 'known', value: clp(minor) })
const minorOf = (value: MeasuredMoney) => {
  if (value.state === 'unknown') throw new Error('se esperaba un importe')
  return BigInt(value.value.minor)
}

const plan = (n: number, amount: bigint, count: number, firstClosingOn: string, postedOn: string): PlannedPurchase => ({
  entryId: entryId(n),
  description: `Compra sintética ${n}`,
  occurredOn: postedOn,
  postedOn,
  amount: clp(amount),
  refunded: false,
  count,
  firstClosingOn,
})

type Input = {
  owed: bigint
  statement?: {
    total: bigint
    owedAtClosing: bigint
    payments?: bigint
    closingOn?: string
    dueOn?: string
    onClosing?: ClosingPayment[]
  }
  plans?: PlannedPurchase[]
  terms?: CardBasis['terms']
  today?: string
  openingKnown?: boolean
}
const TERMS = { effectiveFrom: '2026-01-01', creditLimit: clp(1_000_000n), closingDay: 20, dueDay: 5 }
const basis = ({ owed, statement, plans = [], terms = TERMS, today = '2026-03-25', openingKnown = true }: Input) =>
  CardBasisSchema.parse({
    today,
    account: {
      accountId: idOf('card'),
      productKind: 'credit_card',
      unit: 'CLP',
      status: 'open',
      version: 1,
      openingKnown,
      quantity: clp(-owed),
      cost: clp(-owed),
    },
    name: 'Tarjeta sintética',
    institution: null,
    terms,
    statement: statement
      ? {
          id: '00000000-0000-4000-8000-000000000070',
          closingOn: statement.closingOn ?? '2026-03-20',
          dueOn: statement.dueOn ?? '2026-04-05',
          total: clp(statement.total),
          minimum: null,
        }
      : null,
    sinceClosing: statement
      ? {
          quantityAtClosing: clp(-statement.owedAtClosing),
          payments: clp(statement.payments ?? 0n),
          onClosing: statement.onClosing ?? [],
        }
      : null,
    plans,
  })
const view = (input: Input): CardSummary => CardSummarySchema.parse(expectOk(cardSummary(basis(input))))

describe('calendario', () => {
  it.each([
    ['2026-01-31', 1, 31, '2026-02-28'],
    ['2028-01-31', 1, 31, '2028-02-29'],
    ['2026-02-28', 1, 31, '2026-03-31'],
    ['2026-12-05', 1, 5, '2027-01-05'],
    ['2026-03-31', 0, 30, '2026-03-30'],
  ])('%s más %i meses, día %i → %s', (date, months, day, expected) => {
    expect(monthsAfter(date, months, day)).toBe(expected)
  })

  it('la siguiente fecha es siempre posterior y respeta el fin de mes', () => {
    expect(nextOnDay('2026-03-20', 5)).toBe('2026-04-05')
    expect(nextOnDay('2026-03-05', 5)).toBe('2026-04-05')
    expect(nextOnDay('2026-02-28', 31)).toBe('2026-03-31')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('cuotas sin interés', () => {
  const parts = (amount: bigint, count: number, first = '2026-01-20', closingDay: number | null = 20) =>
    installmentsOf(plan(1, amount, count, first, '2026-01-10'), { closingDay })

  it('100 pesos en 3 cuotas son 34, 33 y 33, una por cierre', () => {
    expect(parts(100n, 3).map(({ amount, closingOn, number }) => [number, amount.minor, closingOn])).toEqual([
      [1, '34', '2026-01-20'],
      [2, '33', '2026-02-20'],
      [3, '33', '2026-03-20'],
    ])
  })

  it('después de un mes corto vuelve al día de cierre', () => {
    const dates = (closingDay: number | null) =>
      parts(300n, 3, '2026-02-28', closingDay).map(({ closingOn }) => closingOn)
    expect(dates(31)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30'])
    expect(dates(null)).toEqual(['2026-02-28', '2026-03-28', '2026-04-28'])
  })

  it('siempre suman exactamente la compra', () => {
    fc.assert(
      fc.property(fc.bigInt(1n, 10n ** 15n), fc.integer({ min: 1, max: 60 }), (amount, count) => {
        const sum = parts(amount, count).reduce((total, part) => total + BigInt(part.amount.minor), 0n)
        return sum === amount
      }),
    )
  })

  it('el primer cierre es el que sigue a la contabilización, nunca uno ya facturado', () => {
    const card = { terms: TERMS, statement: null, nextClosingOn: '2026-04-20' }
    expect(firstClosing('2026-03-20', card)).toBe('2026-03-20')
    expect(firstClosing('2026-03-21', card)).toBe('2026-04-20')
    // El emisor cerró el 17: lo comprado el 18 entra en abril.
    const early = view({ owed: 0n, statement: { total: 0n, owedAtClosing: 0n, closingOn: '2026-03-17' } })
    expect(firstClosing('2026-03-18', early)).toBe('2026-04-20')
    expect(firstClosing('2026-03-18', { ...card, terms: null })).toBeNull()
  })
})

describe('situación de una tarjeta', () => {
  // 300.000 en 3 cuotas desde marzo y 50.000 al contado, ya facturados; 20.000 después del cierre.
  const purchase = plan(1, 300_000n, 3, '2026-03-20', '2026-03-10')
  const billed = { total: 150_000n, owedAtClosing: 350_000n }

  it('reparte la deuda por cuándo se cobra', () => {
    const card = view({ owed: 370_000n, statement: billed, plans: [purchase] })
    expect(card).toMatchObject({
      debt: known(370_000n),
      billed: known(150_000n),
      next: { state: 'estimated', value: clp(120_000n), reasons: ['issuer_unconfirmed'] },
      future: { state: 'estimated', value: clp(100_000n) },
      nextClosingOn: '2026-04-20',
      nextDueOn: '2026-05-05',
      statement: { state: 'unpaid', outstanding: clp(150_000n), difference: known(0n) },
    })
    expect(card.upcoming).toMatchObject([
      { closingOn: '2026-04-20', dueOn: '2026-05-05', total: clp(100_000n), installments: [{ number: 2, count: 3 }] },
      { closingOn: '2026-05-20', dueOn: '2026-06-05', total: clp(100_000n), installments: [{ number: 3, count: 3 }] },
    ])
  })

  it('el cupo disponible es una estimación y sin cupo es desconocido', () => {
    const available = (input: Partial<Input>) => view({ owed: 370_000n, ...input }).available
    expect(available({})).toEqual({ state: 'estimated', value: clp(630_000n), reasons: ['issuer_unconfirmed'] })
    expect(available({ terms: { ...TERMS, creditLimit: null } })).toEqual({
      state: 'unknown',
      reasons: ['not_tracked'],
    })
    expect(available({ terms: null })).toMatchObject({ state: 'unknown' })
    // Un saldo a favor no aumenta el cupo.
    expect(available({ owed: -10_000n })).toMatchObject({ value: clp(1_000_000n) })
  })

  it.each([
    ['sin pagos', 0n, '2026-03-25', 'unpaid', 150_000n],
    ['pago parcial: el resto sigue visible', 60_000n, '2026-03-25', 'partially_paid', 90_000n],
    ['el día del vencimiento todavía se puede pagar', 60_000n, '2026-04-05', 'partially_paid', 90_000n],
    ['vencido con un pago parcial', 60_000n, '2026-04-06', 'overdue', 90_000n],
    ['pagado completo', 150_000n, '2026-04-06', 'paid', 0n],
    ['pagado de más', 170_000n, '2026-03-25', 'paid', 0n],
  ])('estado de cuenta: %s', (_, payments, today, state, outstanding) => {
    const card = view({ owed: 370_000n - payments, statement: { ...billed, payments }, plans: [purchase], today })
    expect(card.statement).toMatchObject({ state, outstanding: clp(outstanding) })
    expect(card.billed).toEqual(known(outstanding))
    // Un pago solo mueve lo facturado; lo que sobra rebaja el próximo.
    expect(minorOf(card.next)).toBe(payments > 150_000n ? 100_000n : 120_000n)
  })

  it('una diferencia con el emisor queda a la vista y no altera la deuda', () => {
    const card = view({ owed: 370_000n, statement: { ...billed, total: 153_500n }, plans: [purchase] })
    expect(card.statement?.difference).toEqual(known(3_500n))
    expect(card.debt).toEqual(known(370_000n))
    expect(minorOf(card.next)).toBe(120_000n)
  })

  it('lo facturado, lo próximo y lo futuro suman la deuda más la diferencia', () => {
    const amount = fc.bigInt(0n, 10n ** 12n)
    const planned = fc.record({
      amount: fc.bigInt(1n, 10n ** 10n),
      count: fc.integer({ min: 2, max: 48 }),
      posted: fc.integer({ min: -400, max: 5 }),
    })
    fc.assert(
      fc.property(
        amount,
        amount,
        amount,
        amount,
        fc.array(planned, { maxLength: 6 }),
        (owed, total, at, paid, list) => {
          const plans = list.map(({ amount, count, posted }, index) => {
            const postedOn = addDays('2026-03-20', posted)
            return plan(index + 1, amount, count, nextOnDay(postedOn, 20), postedOn)
          })
          const card = view({ owed, statement: { total, owedAtClosing: at, payments: paid }, plans })
          const difference = card.statement?.difference
          if (difference === undefined) return false
          const parts = minorOf(card.billed) + minorOf(card.next) + minorOf(card.future)
          return parts === minorOf(card.debt) + minorOf(difference)
        },
      ),
    )
  })

  it('un cierre real unos días antes o después no cambia a qué estado pertenece cada cuota', () => {
    for (const closingOn of ['2026-03-17', '2026-03-20', '2026-03-24']) {
      const card = view({ owed: 350_000n, statement: { ...billed, closingOn }, plans: [purchase] })
      expect(card.nextClosingOn).toBe('2026-04-20')
      expect(card.statement?.difference).toEqual(known(0n))
      expect(card.upcoming).toHaveLength(2)
    }
  })

  it('sin estado de cuenta no se inventa lo facturado', () => {
    const card = view({ owed: 300_000n, plans: [purchase], today: '2026-03-15' })
    expect(card).toMatchObject({
      statement: null,
      billed: { state: 'unknown', reasons: ['not_tracked'] },
      next: { state: 'unknown', reasons: ['not_tracked'] },
      future: { state: 'estimated', value: clp(200_000n) },
      nextClosingOn: '2026-03-20',
    })
  })

  it('sin día de cierre las fechas son desconocidas, pero las cuotas conservan las suyas', () => {
    const card = view({ owed: 350_000n, statement: billed, plans: [purchase], terms: null })
    expect(card).toMatchObject({ nextClosingOn: null, nextDueOn: null, billed: known(150_000n) })
    expect([card.next.state, card.future.state]).toEqual(['unknown', 'unknown'])
    expect(card.upcoming.map(({ closingOn, dueOn }) => [closingOn, dueOn])).toEqual([
      ['2026-04-20', null],
      ['2026-05-20', null],
    ])
  })

  it('un estado de cuenta atrasado se nota en lo que depende de él', () => {
    const { next } = view({ owed: 370_000n, statement: billed, plans: [purchase], today: '2026-04-22' })
    expect(next).toMatchObject({ state: 'estimated', reasons: ['issuer_unconfirmed', 'source_outdated'] })
  })

  it('una devolución deja las cuotas por confirmar', () => {
    const plans = [{ ...purchase, refunded: true }]
    const { future, statement } = view({ owed: 270_000n, statement: billed, plans })
    expect(future).toMatchObject({ state: 'estimated', reasons: ['issuer_unconfirmed', 'pending_review'] })
    expect(statement?.difference).toMatchObject({ state: 'estimated', reasons: ['pending_review'] })
  })

  it('con apertura desconocida, la deuda y el cupo también lo son', () => {
    const card = view({ owed: 20_000n, statement: billed, openingKnown: false })
    const unknown = { state: 'unknown', reasons: ['opening_unknown'] }
    expect([card.debt, card.available, card.statement?.difference]).toEqual([unknown, unknown, unknown])
    expect(card.billed).toEqual(known(150_000n))
  })

  it('rechaza una lectura incoherente', () => {
    const input = basis({ owed: 1n })
    expect(codeOf(cardSummary({ ...input, terms: { ...TERMS, creditLimit: money('USD', 1n) } }))).toBe('unit_mismatch')
    expect(codeOf(cardSummary({ ...input, account: { ...input.account, productKind: 'mortgage' } }))).toBe(
      'invalid_input',
    )
  })
})

describe('pago hecho el mismo día del cierre', () => {
  // Debía 100.000 y pagó 100.000 el día del cierre: el ledger tiene cero a esa fecha.
  const summary = (answer: ClosingPayment['answer'], total: bigint, paid = 100_000n) =>
    view({
      owed: 100_000n - paid,
      statement: {
        total,
        owedAtClosing: 100_000n - paid,
        onClosing: [{ entryId: entryId(1), amount: clp(paid), answer }],
      },
    })

  it('si el emisor no alcanzó a descontarlo, paga ese estado de cuenta', () => {
    expect(summary('excluded', 100_000n)).toMatchObject({
      statement: { state: 'paid', paid: clp(100_000n), outstanding: clp(0n), difference: known(0n) },
      billed: known(0n),
      debt: known(0n),
    })
    expect(summary('excluded', 100_000n, 40_000n)).toMatchObject({
      statement: { state: 'partially_paid', difference: known(0n) },
      billed: known(60_000n),
    })
  })

  it('si ya lo había descontado, no se resta otra vez', () => {
    expect(summary('included', 60_000n, 40_000n)).toMatchObject({
      statement: { state: 'unpaid', paid: clp(0n), difference: known(0n) },
      billed: known(60_000n),
    })
  })

  it('sin respuesta muestra la deuda mayor como estimación y deja el pago a la vista', () => {
    const { statement, billed, next } = summary(null, 100_000n)
    expect(billed).toEqual({ state: 'estimated', value: clp(100_000n), reasons: ['pending_review'] })
    expect(statement?.difference).toMatchObject({ state: 'estimated', reasons: ['pending_review'] })
    expect(next).toMatchObject({ reasons: ['issuer_unconfirmed', 'pending_review'] })
    expect(statement?.onClosing).toEqual([{ entryId: entryId(1), amount: clp(100_000n), answer: null }])
  })

  it('la respuesta nunca cambia la deuda, y lo facturado más lo próximo la explican igual', () => {
    const minor = fc.bigInt(0n, 1_000_000n)
    fc.assert(
      fc.property(minor, minor, fc.bigInt(1n, 1_000_000n), minor, (total, owedAtClosing, amount, later) => {
        for (const answer of ['included', 'excluded', null] as const) {
          const { billed, next, statement, debt } = view({
            owed: owedAtClosing + later,
            statement: { total, owedAtClosing, onClosing: [{ entryId: entryId(1), amount: clp(amount), answer }] },
          })
          expect(debt).toEqual(known(owedAtClosing + later))
          expect(minorOf(billed) + minorOf(next)).toBe(minorOf(debt) + minorOf(statement?.difference as MeasuredMoney))
        }
      }),
    )
  })
})
