import { describe, expect, it } from 'vitest'
import {
  AvailabilitySchema,
  GOAL_RPC,
  GoalSchema,
  LOAN_RPC,
  type Money,
  money,
  RECURRENCE_RPC,
  RecurrenceSchema,
} from '@/contracts'

const ID = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const idempotency = { source: 'manual', connectionId: null, reference: 'p-1' }
const clp = (minor: bigint) => money('CLP', minor)
const uf = (minor: bigint) => money('CLF', minor)

describe('recurrencias', () => {
  const terms = {
    kind: 'expense',
    description: 'Arriendo sintético',
    accountId: ID,
    categoryId: null,
    unit: 'CLF',
    expected: { kind: 'fixed', amount: uf(150_000n) },
    frequency: { period: 'month', every: 1, day: 31 },
    toleranceDays: 3,
    startsOn: '2026-02-28',
  }
  const { request } = RECURRENCE_RPC.save_recurrence
  const accepts = (change: object) =>
    request.safeParse({ idempotency, recurrenceId: null, ...terms, ...change }).success

  it('el importe puede ser desconocido, pero no cero ni de otra unidad', () => {
    expect(accepts({})).toBe(true)
    expect(accepts({ expected: { kind: 'variable', estimate: null } })).toBe(true)
    expect(accepts({ expected: { kind: 'variable', estimate: uf(0n) } })).toBe(false)
    expect(accepts({ expected: { kind: 'variable', estimate: clp(1n) } })).toBe(false)
    expect(accepts({ expected: { kind: 'fixed', amount: clp(1n) } })).toBe(false)
    expect(accepts({ ownerId: ID })).toBe(false)
  })

  it('una frecuencia mensual exige su día y una semanal no lo admite', () => {
    expect(accepts({ frequency: { period: 'month', every: 1 } })).toBe(false)
    expect(accepts({ frequency: { period: 'week', every: 2 } })).toBe(true)
    expect(accepts({ frequency: { period: 'week', every: 2, day: 5 } })).toBe(false)
  })

  it('la lectura trae las versiones en orden y solo ocurrencias resueltas', () => {
    const later = { ...terms, startsOn: '2026-06-01' }
    const read = (versions: unknown[], resolution: unknown = { state: 'settled', entryId: ID }) =>
      RecurrenceSchema.safeParse({
        id: ID,
        versions,
        endsOn: null,
        resolved: [{ expectedOn: '2026-02-28', resolution }],
      }).success
    expect(read([terms, later])).toBe(true)
    expect(read([later, terms])).toBe(false)
    expect(read([terms, terms])).toBe(false)
    expect(read([])).toBe(false)
    expect(read([terms], { state: 'pending' })).toBe(false)
  })
})

describe('calendario de un crédito', () => {
  const installment = (
    number: number,
    dueOn: string,
    total: Money,
    parts: [Money, Money, Money, Money] | null = null,
  ) => ({
    number,
    dueOn,
    total,
    breakdown: parts && { principal: parts[0], interest: parts[1], fees: parts[2], insurance: parts[3] },
  })
  const accepts = (...installments: unknown[]) =>
    LOAN_RPC.set_loan_schedule.request.safeParse({
      ...{ idempotency, accountId: ID, asOf: '2026-01-10', source: 'issuer', installments },
    }).success

  it('el desglose suma exactamente el total, o no se informa', () => {
    const total = uf(150_000n)
    expect(accepts(installment(13, '2026-02-05', total))).toBe(true)
    expect(accepts(installment(13, '2026-02-05', total, [uf(90_000n), uf(55_000n), uf(1_000n), uf(4_000n)]))).toBe(true)
    expect(accepts(installment(13, '2026-02-05', total, [uf(90_000n), uf(55_000n), uf(1_000n), uf(3_999n)]))).toBe(
      false,
    )
    expect(accepts(installment(13, '2026-02-05', total, [uf(150_000n), clp(0n), uf(0n), uf(0n)]))).toBe(false)
    expect(accepts(installment(13, '2026-02-05', total, [uf(160_000n), uf(-10_000n), uf(0n), uf(0n)]))).toBe(false)
  })

  it('las cuotas van en orden, sin repetirse y en una sola unidad', () => {
    const first = installment(1, '2026-02-05', clp(100n))
    expect(accepts(first, installment(2, '2026-03-05', clp(100n)))).toBe(true)
    expect(accepts(first, installment(1, '2026-03-05', clp(100n)))).toBe(false)
    expect(accepts(first, installment(2, '2026-02-05', clp(100n)))).toBe(false)
    expect(accepts(first, installment(2, '2026-03-05', uf(100n)))).toBe(false)
    expect(accepts()).toBe(false)
  })

  it('un mismo asiento no respalda dos veces una cuota', () => {
    const settle = (entryIds: string[]) =>
      LOAN_RPC.settle_loan_installment.request.safeParse({ idempotency, accountId: ID, number: 1, entryIds }).success
    expect(settle([ID, OTHER])).toBe(true)
    expect(settle([])).toBe(true)
    expect(settle([ID, ID])).toBe(false)
  })
})

describe('metas y reservas', () => {
  it('una reserva puede liberarse, pero no ser negativa', () => {
    const accepts = (amount: Money) =>
      GOAL_RPC.set_reserve.request.safeParse({ idempotency, goalId: ID, accountId: ID, amount }).success
    expect([accepts(clp(1n)), accepts(clp(0n)), accepts(clp(-1n))]).toEqual([true, true, false])
  })

  it('solo una meta activa aparta dinero, y cada cuenta aparece una vez', () => {
    const reserve = { accountId: ID, amount: clp(10n) }
    const accepts = (status: string, closedOn: string | null, reserves: unknown[]) =>
      GoalSchema.safeParse({
        ...{ id: ID, name: 'Vacaciones', target: null, targetOn: null, covers: null, status, closedOn, reserves },
      }).success
    expect(accepts('active', null, [reserve, { ...reserve, accountId: OTHER }])).toBe(true)
    expect(accepts('active', null, [reserve, reserve])).toBe(false)
    expect(accepts('active', '2026-01-15', [])).toBe(false)
    for (const status of ['completed', 'cancelled']) {
      expect(accepts(status, '2026-01-15', [])).toBe(true)
      expect(accepts(status, '2026-01-15', [reserve])).toBe(false)
      expect(accepts(status, null, [])).toBe(false)
    }
  })
})

it('el dinero libre admite datos desconocidos y un horizonte que no termina antes de hoy', () => {
  const unknown = { state: 'unknown', reasons: ['not_tracked'] }
  const known = { state: 'known', value: clp(1n) }
  const view = {
    today: '2026-01-15',
    until: '2026-02-15',
    ...{ liquid: known, reserved: known, committed: unknown, covered: unknown, free: unknown, expectedIncome: unknown },
    payments: [],
    unconfirmed: [],
    overReserved: [],
    unscheduled: [ID],
    ...{ liquidAccounts: [], liquidReserves: [], incomes: [], undated: [], possiblyPaid: [] },
  }
  expect(AvailabilitySchema.safeParse(view).success).toBe(true)
  expect(AvailabilitySchema.safeParse({ ...view, until: '2026-01-14' }).success).toBe(false)
})
