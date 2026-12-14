import { describe, expect, it, vi } from 'vitest'
import { readPlanning, setLoanSchedule, setReserve } from '@/application/planning'
import {
  fail,
  type Goal,
  type LoanSchedule,
  type LoanSummary,
  money,
  ok,
  type PlanningBasis,
  SYSTEM_ACCOUNT_ROLES,
  type SystemAccountRole,
  type UnlinkedMovement,
} from '@/contracts'
import { goalProgress, loanSummary } from '@/domain/planning'
import { entryId, expectOk, idOf, quote } from '../domain/support'

const TODAY = '2026-01-15'
const ID = '00000000-0000-4000-8000-0000000000a1'
const clp = (minor: bigint) => money('CLP', minor)
const uf = (minor: bigint) => money('CLF', minor)
const valuation = { today: TODAY, bookUnit: 'CLP' as const, officialQuotes: [quote('CLF', '40000')] }
const idempotency = { source: 'manual' as const, connectionId: null, reference: 'p-1' }

const goal = (extra: Partial<Goal>): Goal => ({
  ...{ id: ID, name: 'Meta', target: clp(1_000_000n), targetOn: null, covers: null, reserves: [] },
  ...{ status: 'active', closedOn: null },
  ...extra,
})
const progress = (extra: Partial<Goal>, input: Parameters<typeof goalProgress>[1] = valuation) =>
  expectOk(goalProgress(goal(extra), input))

describe('avance de una meta', () => {
  const reserves = [{ accountId: idOf('bank'), amount: clp(250_000n) }]

  it('reparte lo que falta entre los meses que quedan, sin quedar corto', () => {
    // 15 de enero, 15 de febrero y 15 de marzo.
    const { reserved, remaining, monthly } = progress({ reserves, targetOn: '2026-04-14' })
    expect([reserved, remaining, monthly]).toMatchObject([
      { state: 'known', value: { minor: '250000' } },
      { value: { minor: '750000' } },
      { value: { minor: '250000' } },
    ])
    expect(progress({ reserves, targetOn: '2026-04-15' }).monthly).toMatchObject({ value: { minor: '187500' } })
    expect(progress({ target: clp(100n), targetOn: '2026-03-20' }).monthly).toMatchObject({ value: { minor: '34' } })
  })

  it('una meta cumplida no pide aportes negativos, y una vencida no propone una cuota', () => {
    const done = progress({ target: clp(200_000n), reserves, targetOn: '2026-06-01' })
    expect(done.remaining).toMatchObject({ state: 'known', value: { minor: '0' } })
    expect(done.monthly).toMatchObject({ value: { minor: '0' } })
    expect(progress({ reserves, targetOn: '2026-01-14' })).toMatchObject({
      remaining: { value: { minor: '750000' } },
      monthly: null,
    })
    expect(progress({ target: null, reserves })).toMatchObject({ remaining: null, monthly: null })
  })

  it('una meta completada o cancelada no pide más aportes', () => {
    for (const status of ['completed', 'cancelled'] as const) {
      expect(progress({ status, closedOn: TODAY, targetOn: '2026-06-01' })).toMatchObject({
        ...{ status, closedOn: TODAY, remaining: null, monthly: null },
      })
    }
  })

  it('conserva la unidad del objetivo si puede, y sin valor de la UF no inventa lo que falta', () => {
    const inUf = { target: uf(1_000_000n), reserves: [{ accountId: idOf('mortgage'), amount: uf(400_000n) }] }
    expect(progress(inUf).remaining).toEqual({ state: 'known', value: uf(600_000n) })
    // 100 UF a 40.000 pesos, menos lo reservado en pesos.
    const mixed = { target: uf(1_000_000n), reserves }
    expect(progress(mixed).remaining).toMatchObject({ value: { unit: 'CLP', minor: '3750000' } })
    expect(progress(mixed, { ...valuation, officialQuotes: [] }).remaining).toEqual({
      state: 'unknown',
      reasons: ['fx_missing'],
    })
  })
})

const breakdown = { principal: uf(90_000n), interest: uf(55_000n), fees: uf(1_000n), insurance: uf(4_000n) }
const schedule: LoanSchedule = {
  ...{ accountId: idOf('mortgage'), asOf: '2026-01-01', source: 'issuer' },
  installments: [
    { number: 7, dueOn: '2025-12-10', total: uf(150_000n), breakdown },
    { number: 8, dueOn: '2026-01-10', total: uf(150_000n), breakdown },
    { number: 9, dueOn: '2026-02-10', total: uf(150_000n), breakdown },
    { number: 10, dueOn: '2026-03-10', total: uf(150_000n), breakdown: null },
  ],
  settled: [{ number: 7, entryIds: [entryId(7)] }],
}

describe('situación de un crédito', () => {
  it('separa el costo de lo que reduce la deuda y no completa lo que falta', () => {
    const summary: LoanSummary = expectOk(loanSummary(schedule, TODAY, []))
    expect(summary).toMatchObject({ next: { number: 9 }, pending: 3, settled: 1 })
    expect(summary.unconfirmed.map(({ number }) => number)).toEqual([8])
    expect(summary.remaining).toEqual({ state: 'known', value: uf(450_000n) })
    expect(summary.cost).toEqual({ state: 'estimated', value: uf(120_000n), reasons: ['not_tracked'] })
    const paid = schedule.installments.map(({ number }) => ({ number, entryIds: [entryId(number)] }))
    expect(expectOk(loanSummary({ ...schedule, settled: paid }, TODAY, []))).toMatchObject({
      ...{ next: null, unconfirmed: [], pending: 0, settled: 4 },
      remaining: { state: 'known', value: { minor: '0' } },
    })
  })

  it('propone los pagos cercanos a cada cuota pendiente, y ninguno a una pagada', () => {
    const payment = (n: number, occurredOn: string, amount = clp(6_000_000n)): UnlinkedMovement => ({
      ...{ entryId: entryId(n), kind: 'debt_payment', accountId: idOf('mortgage'), occurredOn, amount },
      description: 'Pago sintético',
    })
    const movements = [payment(3, '2026-01-12'), payment(2, '2026-01-08', uf(150_000n)), payment(1, '2025-12-10')]
    expect(expectOk(loanSummary(schedule, TODAY, movements)).candidates).toEqual([
      {
        number: 8,
        movements: [
          { entryId: entryId(2), exact: true },
          { entryId: entryId(3), exact: false },
        ],
      },
    ])
  })
})

describe('casos de uso', () => {
  const system = Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, clp(0n)]))
  const basis: PlanningBasis = {
    overview: {
      ...{ generatedAt: `${TODAY}T15:00:00Z`, today: TODAY, bookUnit: 'CLP', officialQuotes: [], reviewCount: 0 },
      accounts: [
        {
          ...{ accountId: idOf('mortgage'), productKind: 'mortgage', unit: 'CLF', status: 'open', version: 1 },
          ...{ openingKnown: true, quantity: uf(-9_000_000n), cost: clp(-36_000_000n) },
        },
      ],
      month: {
        ...{ from: '2026-01-01', to: TODAY, unmeasuredFx: [], unmeasuredUf: [] },
        system: system as Record<SystemAccountRole, ReturnType<typeof clp>>,
      },
    },
    ...{ horizon: 3, cards: [], recurrences: [], loans: [schedule], goals: [goal({})], movements: [] },
  }

  it('usa el horizonte elegido, salvo que la pantalla pida otro', async () => {
    const planning = { basis: async () => ok(basis) }
    expect(expectOk(await readPlanning(null, { planning }))).toMatchObject({
      availability: { until: '2026-04-15' },
      loans: [{ pending: 3 }],
      goals: [{ name: 'Meta' }],
    })
    expect(expectOk(await readPlanning(1, { planning })).availability.until).toBe('2026-02-15')
    expect(await readPlanning(null, { planning: { basis: async () => fail('unavailable') } })).toEqual(
      fail('unavailable'),
    )
  })

  it('no envía a la base una solicitud inválida ni un calendario con fecha futura', async () => {
    const save = vi.fn(async () => fail('unavailable'))
    const planning = { setReserve: save, setLoanSchedule: save }
    const reserve = { idempotency, goalId: ID, accountId: idOf('bank'), amount: clp(-1n) }
    expect(await setReserve(reserve, { planning })).toEqual(fail('invalid_input'))
    const { settled: _, ...terms } = schedule
    const future = { idempotency, ...terms, asOf: '2026-01-16' }
    const now = () => new Date(`${TODAY}T15:00:00Z`)
    expect(await setLoanSchedule(future, { planning }, now)).toEqual(fail('invalid_input', 'future_date'))
    expect(save).not.toHaveBeenCalled()
    await setLoanSchedule({ ...future, asOf: TODAY }, { planning }, now)
    expect(save).toHaveBeenCalledOnce()
  })
})
