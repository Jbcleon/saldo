import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { availabilityFrom } from '@/application/availability'
import {
  type AccountPosition,
  AvailabilitySchema,
  type CardBasis,
  type FxQuote,
  fail,
  type Goal,
  type Horizon,
  type LoanSchedule,
  type MeasuredAggregateMoney,
  type Money,
  money,
  PlanningBasisSchema,
  type Recurrence,
  SYSTEM_ACCOUNT_ROLES,
} from '@/contracts'
import { ACCOUNTS, type AccountKey, entryId, expectOk, idOf } from '../domain/support'

const TODAY = '2026-03-25'
const clp = (minor: bigint) => money('CLP', minor)
const uf = (minor: bigint) => money('CLF', minor)
const known = (minor: bigint) => ({ state: 'known', value: clp(minor) })
const estimated = (minor: bigint, ...reasons: string[]) => ({ state: 'estimated', value: clp(minor), reasons })
const unknown = (...reasons: string[]) => ({ state: 'unknown', reasons })
const minorOf = (measured: MeasuredAggregateMoney) => {
  if (measured.state === 'unknown') throw new Error('se esperaba un importe')
  return BigInt(measured.value.minor)
}
const uuid = (n: number) => `00000000-0000-4000-a000-${n.toString().padStart(12, '0')}`

const official: FxQuote = {
  base: 'CLF',
  quote: 'CLP',
  rate: '40000',
  date: TODAY,
  source: 'official',
  provider: 'sii_uf',
  reference: 'UF sintética',
}
const holding = (key: AccountKey, quantity: bigint, openingKnown = true): AccountPosition => ({
  accountId: idOf(key),
  productKind: ACCOUNTS[key].productKind,
  unit: ACCOUNTS[key].unit,
  status: 'open',
  version: 1,
  openingKnown,
  quantity: money(ACCOUNTS[key].unit, quantity),
  cost: clp(quantity),
})

type Input = {
  accounts?: AccountPosition[]
  cards?: CardBasis[]
  recurrences?: Recurrence[]
  loans?: LoanSchedule[]
  goals?: Goal[]
  officialQuotes?: FxQuote[]
}
const basis = ({ accounts = [holding('bank', 1_000_000n)], officialQuotes = [official], ...rest }: Input) =>
  PlanningBasisSchema.parse({
    overview: {
      generatedAt: `${TODAY}T15:00:00Z`,
      today: TODAY,
      bookUnit: 'CLP',
      accounts,
      officialQuotes,
      month: {
        from: '2026-03-01',
        to: TODAY,
        system: Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, clp(0n)])),
        unmeasuredFx: [],
        unmeasuredUf: [],
      },
      reviewCount: 0,
    },
    ...{ horizon: 1 as const, cards: [], recurrences: [], loans: [], goals: [], ...rest },
  })
const view = (input: Input, horizon?: Horizon) =>
  AvailabilitySchema.parse(expectOk(availabilityFrom(basis(input), horizon)))

const recurrence = (
  n: number,
  {
    kind = 'expense',
    account = 'bank',
    amount = clp(100_000n),
    day = 5,
    startsOn = '2026-04-01',
    ...extra
  }: {
    kind?: 'income' | 'expense'
    account?: AccountKey
    amount?: Money | null
    day?: number
    startsOn?: string
  } & Partial<Pick<Recurrence, 'endsOn' | 'resolved'>> = {},
): Recurrence => ({
  id: uuid(n),
  versions: [
    {
      kind,
      description: `Recurrencia ${n}`,
      accountId: idOf(account),
      categoryId: null,
      unit: amount?.unit ?? 'CLP',
      expected: amount === null ? { kind: 'variable', estimate: null } : { kind: 'fixed', amount },
      frequency: { period: 'month', every: 1, day },
      toleranceDays: 3,
      startsOn,
    },
  ],
  endsOn: null,
  resolved: [],
  ...extra,
})

/** Cierra el 20 y vence el 5. Último estado de cuenta, del 20 de marzo. */
const card = (owed: bigint, total: bigint, terms: CardBasis['terms'] | undefined = undefined): CardBasis => ({
  today: TODAY,
  account: holding('card', -owed),
  name: 'Tarjeta sintética',
  institution: null,
  terms: terms === undefined ? { effectiveFrom: '2026-01-01', creditLimit: null, closingDay: 20, dueDay: 5 } : terms,
  statement: { id: uuid(99), closingOn: '2026-03-20', dueOn: '2026-04-05', total: clp(total), minimum: null },
  sinceClosing: { quantityAtClosing: clp(-total), payments: clp(0n) },
  plans: [],
})
const withCard = (owed: bigint, total = owed) => ({
  accounts: [holding('bank', 1_000_000n), holding('card', -owed)],
  cards: [card(owed, total)],
})

const loan = (installments: [number, string, Money][], settled: number[] = []): LoanSchedule => ({
  accountId: idOf('mortgage'),
  asOf: '2026-01-01',
  source: 'issuer',
  installments: installments.map(([number, dueOn, total]) => ({ number, dueOn, total, breakdown: null })),
  settled: settled.map((number) => ({ number, entryIds: [entryId(number)] })),
})

const goal = (n: number, reserves: [AccountKey, Money][], covers: Goal['covers'] = null): Goal => ({
  ...{ id: uuid(n), name: `Meta ${n}`, target: null, targetOn: null, covers, archived: false },
  reserves: reserves.map(([key, amount]) => ({ accountId: idOf(key), amount })),
})

describe('dinero libre', () => {
  it('resta lo reservado y lo que vence dentro de un mes', () => {
    const result = view({
      ...withCard(145_000n),
      recurrences: [recurrence(1), recurrence(2, { amount: clp(30_000n), day: 26 })],
      goals: [goal(10, [['bank', clp(200_000n)]])],
    })
    // La del día 26 cae el 26 de abril, después del horizonte.
    expect(result).toMatchObject({
      until: '2026-04-25',
      liquid: known(1_000_000n),
      reserved: known(200_000n),
      committed: known(245_000n),
      covered: known(0n),
      free: known(555_000n),
      unconfirmed: [],
      overReserved: [],
    })
    expect(result.payments.map(({ kind, dueOn, description }) => [kind, dueOn, description])).toEqual([
      ['card', '2026-04-05', null],
      ['recurrence', '2026-04-05', 'Recurrencia 1'],
    ])
    expect(view({ recurrences: [recurrence(1)] }, 3).committed).toEqual(known(300_000n))
    expect(availabilityFrom(basis({}), 2 as Horizon)).toEqual(fail('invalid_input', 'horizon'))
  })

  it('sin obligaciones registradas no afirma que no existan', () => {
    const { committed, reserved, free, expectedIncome } = view({})
    expect(committed).toEqual(unknown('not_tracked'))
    expect(reserved).toEqual(known(0n))
    expect(free).toEqual(estimated(1_000_000n, 'not_tracked'))
    expect(expectedIncome).toEqual(unknown('not_tracked'))
  })

  it('un ingreso o una obligación que ya terminó tampoco permiten afirmarlo', () => {
    const closed = { status: 'closed' as const }
    const cases: Input[] = [
      { recurrences: [recurrence(1, { kind: 'income' })] },
      { recurrences: [recurrence(1, { endsOn: '2026-03-24' })] },
      {
        accounts: [holding('bank', 1_000_000n), { ...holding('card', 0n), ...closed }],
        cards: [{ ...card(0n, 0n), account: { ...holding('card', 0n), ...closed } }],
      },
      {
        accounts: [holding('bank', 1_000_000n), { ...holding('mortgage', 0n), ...closed }],
        loans: [loan([[1, '2026-04-10', uf(1n)]])],
      },
    ]
    for (const input of cases) {
      const { committed, free } = view(input)
      expect(committed).toEqual(unknown('not_tracked'))
      expect(free).toEqual(estimated(1_000_000n, 'not_tracked'))
    }
    // Con una tarjeta abierta y sin deuda, cero sí es un dato.
    expect(view(withCard(0n)).committed).toEqual(known(0n))
    expect(view({ recurrences: [recurrence(1, { endsOn: TODAY })] }).committed).toEqual(known(0n))
  })

  it('los ingresos esperados se informan y no aumentan lo libre', () => {
    const salary = recurrence(1, { kind: 'income', amount: clp(900_000n) })
    const result = view({ recurrences: [salary, recurrence(2)] })
    expect(result.expectedIncome).toEqual(known(900_000n))
    expect(result.free).toEqual(known(900_000n))
    expect(result.payments).toHaveLength(1)
  })

  it('si no se sabe cuánto hay, tampoco cuánto queda libre', () => {
    const accounts = [holding('bank', 5n, false)]
    expect(view({ accounts, recurrences: [recurrence(1)] })).toMatchObject({
      committed: known(100_000n),
      free: unknown('opening_unknown'),
    })
  })

  it('un importe desconocido no es cero: deja estimado el total', () => {
    const { committed, free } = view({ recurrences: [recurrence(1), recurrence(2, { amount: null })] })
    expect(committed).toEqual(estimated(100_000n, 'projected'))
    expect(free).toEqual(estimated(900_000n, 'projected'))
  })
})

describe('recurrencias', () => {
  it('lo resuelto no se suma, y lo pasado sin resolver se pregunta en vez de restarse', () => {
    const resolved = [{ expectedOn: '2026-04-05', resolution: { state: 'settled' as const, entryId: entryId(1) } }]
    expect(view({ recurrences: [recurrence(1, { resolved })] }).committed).toEqual(known(0n))
    const past = view({ recurrences: [recurrence(1, { startsOn: '2026-03-01' })] })
    expect(past.unconfirmed).toEqual([{ kind: 'recurrence', recurrenceId: uuid(1), expectedOn: '2026-03-05' }])
    expect(past.committed).toEqual(estimated(100_000n, 'pending_review'))
    // La de hoy todavía se espera.
    expect(view({ recurrences: [recurrence(1, { startsOn: TODAY, day: 25 })] }, 1).payments).toHaveLength(2)
  })

  it('con tarjeta sale cuando vence el estado de cuenta, no el día del cargo', () => {
    const recurrences = [recurrence(1, { account: 'card', day: 28, startsOn: '2026-03-26' })]
    // El cargo del 28 de marzo se factura el 20 de abril y vence el 5 de mayo.
    expect(view({ ...withCard(0n), recurrences }).committed).toEqual(known(0n))
    const later = view({ ...withCard(0n), recurrences }, 3)
    expect(later.payments.map(({ dueOn }) => dueOn)).toEqual(['2026-05-05', '2026-06-05'])
    expect(later.committed).toEqual(known(200_000n))
  })

  it('con una tarjeta sin fechas, el total queda incompleto', () => {
    const input = { ...withCard(0n), cards: [card(0n, 0n, null)] }
    const result = view({ ...input, recurrences: [recurrence(1, { account: 'card' }), recurrence(2)] })
    expect(result.committed).toEqual(estimated(100_000n, 'not_tracked'))
    expect(result.payments).toHaveLength(1)
  })
})

describe('créditos', () => {
  const accounts = [holding('bank', 1_000_000n), holding('mortgage', -1_000_000n)]

  it('cuenta las cuotas pendientes a la UF de hoy y pregunta por las pasadas', () => {
    const installments: [number, string, Money][] = [
      [1, '2026-02-10', uf(100_000n)],
      [2, '2026-03-10', uf(100_000n)],
      [3, '2026-04-10', uf(100_000n)],
      [4, '2026-05-10', uf(100_000n)],
    ]
    const result = view({ accounts, loans: [loan(installments, [1])] })
    expect(result.payments).toMatchObject([
      {
        kind: 'loan',
        dueOn: '2026-04-10',
        amount: { value: uf(100_000n) },
        bookAmount: estimated(400_000n, 'projected'),
      },
    ])
    expect(result.unconfirmed).toEqual([
      { kind: 'loan', accountId: idOf('mortgage'), number: 2, expectedOn: '2026-03-10' },
    ])
    expect(result.committed).toEqual(estimated(400_000n, 'projected', 'pending_review'))
    expect(result.unscheduled).toEqual([])
  })

  it('una cuota que vence hoy todavía se espera y se descuenta', () => {
    const result = view({ accounts, loans: [loan([[1, TODAY, uf(100_000n)]])] })
    expect(result.payments).toMatchObject([{ kind: 'loan', dueOn: TODAY, bookAmount: known(400_000n) }])
    expect(result.unconfirmed).toEqual([])
    expect(result.free).toEqual(known(600_000n))
  })

  it('una deuda sin cuotas pendientes informadas se nombra y deja el total incompleto', () => {
    for (const loans of [[], [loan([[1, '2026-02-10', uf(1n)]], [1])]]) {
      const result = view({ accounts, loans })
      expect(result.unscheduled).toEqual([idOf('mortgage')])
      expect(result.committed).toEqual(unknown('not_tracked'))
    }
    expect(view({ accounts: [holding('bank', 1n), holding('mortgage', 0n)] }).unscheduled).toEqual([])
  })

  it('sin valor de la UF, la cuota es desconocida y no vale cero', () => {
    const input = { accounts, loans: [loan([[3, '2026-04-10', uf(100_000n)]])], officialQuotes: [] }
    expect(view({ ...input, recurrences: [recurrence(1)] }).committed).toEqual(estimated(100_000n, 'fx_missing'))
  })
})

describe('reservas', () => {
  const covers = { kind: 'recurrence' as const, recurrenceId: uuid(1) }

  it('lo que una reserva aparta para una obligación se descuenta una sola vez', () => {
    const recurrences = [recurrence(1)]
    const free = (minor: bigint) => {
      const result = view({ recurrences, goals: [goal(10, [['bank', clp(minor)]], covers)] })
      return [minorOf(result.covered), minorOf(result.free)]
    }
    expect(free(40_000n)).toEqual([40_000n, 900_000n])
    expect(free(100_000n)).toEqual([100_000n, 900_000n])
    // Lo que excede a la obligación sigue reservado.
    expect(free(150_000n)).toEqual([100_000n, 850_000n])
  })

  it('una meta de un gasto con tarjeta y otra de la tarjeta no cubren lo mismo dos veces', () => {
    const recurrences = [recurrence(1, { account: 'card', day: 28, startsOn: '2026-03-26', endsOn: '2026-03-31' })]
    const debt = { kind: 'debt' as const, accountId: idOf('card') }
    const goals = [goal(10, [['bank', clp(100_000n)]], covers), goal(11, [['bank', clp(300_000n)]], debt)]
    const result = view({ ...withCard(50_000n), recurrences, goals }, 3)
    expect(result).toMatchObject({
      reserved: known(400_000n),
      committed: known(150_000n),
      covered: known(150_000n),
      free: known(600_000n),
    })
  })

  it('reservar una inversión no reduce lo líquido ni cubre una obligación', () => {
    const investment = { ...holding('savings', 500_000n), productKind: 'investment' as const }
    const result = view({
      accounts: [holding('bank', 1_000_000n), investment],
      recurrences: [recurrence(1)],
      goals: [goal(10, [['savings', clp(400_000n)]], covers)],
    })
    expect(result).toMatchObject({ reserved: known(0n), covered: known(0n), free: known(900_000n) })
  })

  it('avisa si una cuenta tiene apartado más de lo que hay, sin reducir la reserva', () => {
    const accounts = [holding('bank', 60_000n), holding('savings', 200_000n)]
    const goals = [goal(10, [['bank', clp(50_000n)]]), goal(11, [['bank', clp(50_000n)]])]
    const result = view({ accounts, recurrences: [recurrence(1, { amount: clp(10_000n) })], goals })
    expect(result).toMatchObject({ reserved: known(100_000n), free: known(150_000n), overReserved: [idOf('bank')] })
  })

  it('nunca se cubre más de lo reservado ni de lo comprometido, y lo libre siempre cuadra', () => {
    const amount = fc.bigInt({ min: 1n, max: 1_000_000n })
    const debt = { kind: 'debt' as const, accountId: idOf('card') }
    const target = fc.constantFrom<Goal['covers']>(null, covers, { ...covers, recurrenceId: uuid(2) }, debt)
    fc.assert(
      fc.property(
        fc.tuple(amount, amount, amount),
        fc.array(fc.tuple(amount, target), { maxLength: 6 }),
        ([owed, first, second], reserves) => {
          const result = view(
            {
              ...withCard(owed),
              recurrences: [
                recurrence(1, { amount: clp(first) }),
                recurrence(2, { amount: clp(second), account: 'card', endsOn: '2026-04-30' }),
              ],
              goals: reserves.map(([minor, covered], i) => goal(i + 10, [['bank', clp(minor)]], covered)),
            },
            3,
          )
          const [liquid, reserved, committed, covered, free] = [
            result.liquid,
            result.reserved,
            result.committed,
            result.covered,
            result.free,
          ].map(minorOf) as [bigint, bigint, bigint, bigint, bigint]
          expect(covered).toBeLessThanOrEqual(reserved)
          expect(covered).toBeLessThanOrEqual(committed)
          expect(free).toBe(liquid - reserved - (committed - covered))
          expect(result.payments.reduce((sum, { bookAmount }) => sum + minorOf(bookAmount), 0n)).toBe(committed)
        },
      ),
      { numRuns: 150 },
    )
  })
})
