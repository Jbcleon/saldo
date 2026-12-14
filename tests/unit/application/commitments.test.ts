import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { readCommitments } from '@/application/commitments'
import {
  type AccountSummary,
  type CardBasis,
  CardBasisSchema,
  type Commitment,
  CommitmentsSchema,
  fail,
  type Horizon,
  type MeasuredAggregateMoney,
  money,
  ok,
  type PlannedPurchase,
  type ProductKind,
  type UnitCode,
} from '@/contracts'
import { cardSummary, commitmentsOf } from '@/domain/credit'
import { entryId, expectOk, idOf } from '../domain/support'

const TODAY = '2026-03-25'
const clp = (minor: bigint) => money('CLP', minor)
const known = (minor: bigint) => ({ state: 'known', value: clp(minor) })
const estimated = (minor: bigint, ...reasons: string[]) => ({ state: 'estimated', value: clp(minor), reasons })
const unknown = (reason: string) => ({ state: 'unknown', reasons: [reason] })
const minorOf = (measured: MeasuredAggregateMoney) =>
  measured.state === 'unknown' ? null : BigInt(measured.value.minor)

const plan = (amount: bigint, count: number, firstClosingOn: string, postedOn: string): PlannedPurchase => ({
  entryId: entryId(1),
  description: 'Compra sintética',
  occurredOn: postedOn,
  postedOn,
  amount: clp(amount),
  refunded: false,
  count,
  firstClosingOn,
})

const TERMS = { effectiveFrom: '2026-01-01', creditLimit: null, closingDay: 20, dueDay: 5 }
type Input = {
  owed: bigint
  statement?: { total: bigint; owedAtClosing: bigint; payments?: bigint; dueOn?: string }
  plans?: PlannedPurchase[]
  terms?: CardBasis['terms']
  openingKnown?: boolean
}
const card = ({ owed, statement, plans = [], terms = TERMS, openingKnown = true }: Input) =>
  CardBasisSchema.parse({
    today: TODAY,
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
          closingOn: '2026-03-20',
          dueOn: statement.dueOn ?? '2026-04-05',
          total: clp(statement.total),
          minimum: null,
        }
      : null,
    sinceClosing: statement
      ? { quantityAtClosing: clp(-statement.owedAtClosing), payments: clp(statement.payments ?? 0n), onClosing: [] }
      : null,
    plans,
  })

const account = (
  key: Parameters<typeof idOf>[0],
  productKind: ProductKind,
  unit: UnitCode,
  minor: bigint | null,
): AccountSummary => ({
  id: idOf(key),
  name: `Cuenta ${key}`,
  institution: null,
  productKind,
  unit,
  balance:
    minor === null ? { state: 'unknown', reasons: ['opening_unknown'] } : { state: 'known', value: money(unit, minor) },
  baseBalance: { state: 'unknown', reasons: ['fx_missing'] },
  baseQuote: null,
  status: 'open',
  lastPostedOn: null,
})
const CARD = account('card', 'credit_card', 'CLP', 0n)
const view = (input: Input, until = '2028-03-25', others: AccountSummary[] = []) =>
  CommitmentsSchema.parse(
    expectOk(commitmentsOf([expectOk(cardSummary(card(input)))], [CARD, ...others], { today: TODAY, until })),
  )

// 300.000 en 3 cuotas desde el cierre de marzo y 45.000 al contado; después del cierre, 60.000 más y un pago de 100.000.
const full: Input = {
  owed: 305_000n,
  statement: { total: 145_000n, owedAtClosing: 345_000n, payments: 100_000n },
  plans: [plan(300_000n, 3, '2026-03-20', '2026-03-10')],
}

describe('compromisos de una tarjeta', () => {
  it('ubica lo facturado, lo próximo y las cuotas en su vencimiento, sin contar nada dos veces', () => {
    const { items, undated, totals, months } = view(full)
    expect(items.map(({ kind, dueOn, amount }) => [kind, dueOn, amount])).toEqual([
      ['statement', '2026-04-05', known(45_000n)],
      ['next_statement', '2026-05-05', estimated(160_000n, 'issuer_unconfirmed')],
      ['installments', '2026-06-05', estimated(100_000n, 'issuer_unconfirmed')],
    ])
    expect(undated).toEqual([])
    expect(totals).toEqual([{ unit: 'CLP', amount: estimated(305_000n, 'issuer_unconfirmed') }])
    expect(months.map(({ from, totals: [total] }) => [from, total && minorOf(total.amount)])).toEqual([
      ['2026-04-01', 45_000n],
      ['2026-05-01', 160_000n],
      ['2026-06-01', 100_000n],
    ])
  })

  it('el horizonte incluye su último día y siempre lo vencido', () => {
    expect(view(full, '2026-05-04').totals).toEqual([{ unit: 'CLP', amount: known(45_000n) }])
    expect(view(full, '2026-05-05').items).toHaveLength(2)
    const late = { ...full, statement: { total: 145_000n, owedAtClosing: 345_000n, dueOn: '2026-03-24' } }
    expect(view({ ...late, owed: 345_000n }, TODAY).items).toMatchObject([
      { kind: 'statement', dueOn: '2026-03-24', overdue: true, amount: known(145_000n) },
    ])
  })

  it('lo que no tiene fecha se informa aparte y el total no parece completo', () => {
    const blind = view({ owed: 80_000n, terms: null })
    expect(blind.items).toEqual([])
    expect(blind.undated).toMatchObject([{ kind: 'undated', dueOn: null, amount: known(80_000n) }])
    expect(blind.totals).toEqual([{ unit: 'CLP', amount: unknown('not_tracked') }])

    // Con estado de cuenta pero sin día de cierre: se conoce lo facturado y el resto de la deuda queda sin fecha.
    const partial = view({ ...full, terms: null })
    expect(partial.items).toMatchObject([{ kind: 'statement', amount: known(45_000n) }])
    expect(partial.undated).toMatchObject([{ kind: 'undated', amount: estimated(260_000n, 'issuer_unconfirmed') }])
    expect(partial.totals).toEqual([{ unit: 'CLP', amount: estimated(45_000n, 'not_tracked') }])

    // Sin día de vencimiento se conoce el importe, no cuándo se paga.
    const noDue = view({ ...full, terms: { ...TERMS, dueDay: null } })
    expect(noDue.undated.map(({ kind }) => kind)).toEqual(['next_statement', 'installments'])
  })

  it('una deuda desconocida no desaparece, y un saldo a favor no es un compromiso', () => {
    expect(view({ owed: 0n, terms: null, openingKnown: false }).undated).toMatchObject([
      { amount: unknown('opening_unknown') },
    ])
    const credit = view({ owed: -5_000n, terms: null })
    expect([credit.items, credit.undated, credit.totals]).toEqual([[], [], []])
  })

  it('lo ubicado y lo que queda sin fecha suman siempre la deuda', () => {
    const positive = fc.bigInt({ min: 1n, max: 10_000_000n })
    fc.assert(
      fc.property(
        fc.record({ amount: positive, count: fc.integer({ min: 1, max: 24 }), cash: positive, later: positive }),
        fc.constantFrom(TERMS, { ...TERMS, dueDay: null }, { ...TERMS, closingDay: null }, null),
        fc.boolean(),
        ({ amount, count, cash, later }, terms, hasStatement) => {
          const owedAtClosing = amount + cash
          const purchase = plan(amount, count, '2026-03-20', '2026-03-10')
          const first = amount / BigInt(count) + (amount % BigInt(count) > 0n ? 1n : 0n)
          const { items, undated } = view(
            {
              owed: owedAtClosing + later,
              plans: [purchase],
              terms,
              ...(hasStatement ? { statement: { total: first + cash, owedAtClosing } } : {}),
            },
            '2030-01-01',
          )
          const sum = (list: Commitment[]) => list.reduce((total, item) => total + (minorOf(item.amount) ?? 0n), 0n)
          expect(sum(items) + sum(undated)).toBe(owedAtClosing + later)
        },
      ),
      { numRuns: 100 },
    )
  })
})

describe('otras cuentas', () => {
  it('un crédito con deuda se nombra como pendiente de calendario, sin importe ni fecha', () => {
    const others = [
      account('mortgage', 'mortgage', 'CLF', 100_000n),
      account('savings', 'savings', 'CLP', 1n),
      account('bank', 'consumer_loan', 'CLP', 0n),
    ]
    const { unscheduled, totals } = view(full, undefined, others)
    expect(unscheduled).toEqual([{ accountId: idOf('mortgage'), accountName: 'Cuenta mortgage' }])
    // La falta de un calendario en UF no vuelve estimado el total en pesos, y las unidades no se suman.
    expect(totals).toEqual([
      { unit: 'CLP', amount: estimated(305_000n, 'issuer_unconfirmed') },
      { unit: 'CLF', amount: unknown('not_tracked') },
    ])
  })
})

describe('lectura', () => {
  const now = () => new Date('2026-03-31T15:00:00Z')
  const ports = (cards = ok([card(full)]), accounts = ok([CARD])) => ({
    cards: { basis: async () => cards },
    reader: { accounts: async () => accounts },
  })

  it('el horizonte se cuenta en meses de calendario', async () => {
    expect(await readCommitments(1, ports(), now)).toMatchObject({
      value: { today: '2026-03-31', until: '2026-04-30' },
    })
    expect(await readCommitments(12, ports(), now)).toMatchObject({ value: { until: '2027-03-31' } })
    expect(await readCommitments(5 as Horizon, ports(), now)).toEqual(fail('invalid_input', 'horizon'))
  })

  it('si una lectura falla no se muestra una parte', async () => {
    expect(await readCommitments(3, ports(fail('unavailable') as never), now)).toEqual(fail('unavailable'))
    expect(await readCommitments(3, ports(undefined, fail('unavailable') as never), now)).toEqual(fail('unavailable'))
  })
})
