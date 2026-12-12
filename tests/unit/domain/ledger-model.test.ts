import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { type AccountId, JournalDraftSchema, type JournalEntry, money } from '@/contracts'
import {
  balancesOf,
  buildOperation,
  buildReversal,
  type OperationContext,
  resultOf,
  sumMeasured,
  validateDraft,
  valuate,
} from '@/domain/ledger'
import {
  ACCOUNTS,
  type AccountKey,
  codeOf,
  confirm,
  contextOf,
  entryId,
  expectOk,
  idOf,
  quote,
  realizedOf,
  refund,
  single,
  transfer,
  unitOf,
} from './support'

const KEYS = Object.keys(ACCOUNTS) as AccountKey[]
const abs = (n: bigint) => (n < 0n ? -n : n)

/** El contexto se reconstruye desde los asientos, como lo haría la lectura real. */
const contextFrom = (entries: readonly JournalEntry[], extra: Partial<OperationContext> = {}): OperationContext => {
  const { accounts } = expectOk(balancesOf(entries, 'CLP'))
  return contextOf(
    Object.fromEntries(KEYS.map((key) => [key, accounts.get(idOf(key)) ?? { quantity: 0n, cost: 0n }])),
    extra,
  )
}

const minor = fc.bigInt({ min: 1n, max: 5_000_000n })
const rate = fc
  .integer({ min: 80_000, max: 120_000 })
  .map((n) => `${Math.trunc(n / 100)}.${(n % 100).toString().padStart(2, '0')}`)
const step = fc.record({
  type: fc.constantFrom('expense', 'income', 'own_transfer', 'debt_payment', 'refund', 'reversal'),
  key: fc.constantFrom(...KEYS),
  asset: fc.constantFrom<AccountKey>('bank', 'euros', 'dollars', 'dollarSavings'),
  other: fc.constantFrom<AccountKey>('bank', 'euros', 'dollars', 'dollarSavings'),
  debt: fc.constantFrom<AccountKey>('card', 'mortgage', 'dollarCard'),
  amount: minor,
  second: minor,
  fee: fc.oneof(fc.constant(0n), minor),
  pick: fc.nat(),
  rates: fc.tuple(rate, rate, rate),
})
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never

/** Ejecuta pasos arbitrarios y descarta solo los que no aplican, como devolver sin una compra previa. */
function run(steps: readonly Step[], allowReversal: boolean): JournalEntry[] {
  let entries: JournalEntry[] = []
  const refunded = new Map<string, bigint>()
  for (const s of steps) {
    const fx = [quote('USD', s.rates[0]), quote('EUR', s.rates[1]), quote('CLF', s.rates[2])]
    const next = entryId(entries.length + 1)
    if (s.type === 'reversal') {
      const candidates = entries.filter((e) => e.kind !== 'reversal' && e.reversedBy === null)
      const target = candidates[s.pick % Math.max(candidates.length, 1)]
      if (!allowReversal || target === undefined) continue
      const reversal = expectOk(buildReversal(target, { reversedOn: '2026-02-01', reason: 'Corrección' }))
      entries = entries.map((e) => (e.id === target.id ? { ...e, reversedBy: next } : e))
      entries.push({ ...reversal, id: next, reversedBy: null, recordedAt: '2026-02-01T12:00:00Z' })
      continue
    }
    let context = contextFrom(entries)
    let operation = single('expense', s.key, s.amount, fx)
    if (s.type === 'income') operation = single('income', s.key, s.amount, fx)
    if (s.type === 'own_transfer' || s.type === 'debt_payment') {
      const to = s.type === 'own_transfer' ? s.other : s.debt
      if (s.asset === to) continue
      const same = ACCOUNTS[s.asset].unit === ACCOUNTS[to].unit
      operation = transfer(s.type, [s.asset, s.amount], [to, same ? s.amount : s.second], fx, s.fee)
    }
    if (s.type === 'refund') {
      const purchases = entries.filter((e) => e.kind === 'expense' && e.reversedBy === null)
      const entry = purchases[s.pick % Math.max(purchases.length, 1)]
      const key = KEYS.find((k) =>
        entry?.postings.some((p) => p.account.kind === 'account' && p.account.id === idOf(k)),
      )
      if (entry === undefined || key === undefined) continue
      const done = refunded.get(entry.id) ?? 0n
      const left = abs(BigInt(entry.postings[0]?.amount.minor ?? '0')) - done
      if (left === 0n) continue
      const amount = s.amount < left ? s.amount : left
      refunded.set(entry.id, done + amount)
      context = contextFrom(entries, { refundOf: { entry, refunded: done } })
      operation = refund(key, amount, entry.id, fx)
    }
    const { draft, unmeasuredFx } = expectOk(buildOperation(operation, context))
    expect(unmeasuredFx).toEqual([])
    entries.push(confirm(draft, entries.length + 1))
  }
  return entries
}

describe('secuencias arbitrarias de operaciones', () => {
  const steps = fc.array(step, { minLength: 1, maxLength: 25 })

  it('cada asiento cumple el contrato y las invariantes, y la ecuación contable cuadra', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        const entries = run(sequence, true)
        for (const { id, reverses, reversedBy, recordedAt, ...draft } of entries) {
          if (draft.kind === 'reversal') continue
          expect(JournalDraftSchema.safeParse(draft).success).toBe(true)
          expect(codeOf(validateDraft(draft as never, unitOf))).toBe('ok')
        }
        const balances = expectOk(balancesOf(entries, 'CLP'))
        const netWorth = [...balances.accounts.values()].reduce((sum, { cost }) => sum + cost, 0n)
        const result = expectOk(resultOf(balances, 'CLP'))
        // Patrimonio a costo = ingresos − gastos + diferencias realizadas (sin aperturas en esta secuencia).
        expect(netWorth).toBe(
          BigInt(result.income.minor) - BigInt(result.expense.minor) + BigInt(result.fxRealized.minor),
        )
      }),
      { numRuns: 300 },
    )
  })

  it('sin reversiones, un saldo vacío no conserva costo y el costo mantiene el signo del saldo', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        for (const { quantity, cost } of expectOk(balancesOf(run(sequence, false), 'CLP')).accounts.values()) {
          if (quantity === 0n) expect(cost).toBe(0n)
          else expect(cost === 0n || cost > 0n === quantity > 0n).toBe(true)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('una salida parcial conserva el costo promedio, con un error menor a una unidad', () => {
    fc.assert(
      fc.property(minor, minor, rate, (quantity, part, spot) => {
        const cost = quantity * 9n + 7n
        const out = part % quantity
        if (out === 0n) return
        const operation = single('expense', 'dollars', out, [quote('USD', spot)])
        const { draft } = expectOk(buildOperation(operation, contextOf({ dollars: { quantity, cost } })))
        const moved = expectOk(balancesOf([draft], 'CLP')).accounts.get(idOf('dollars'))?.cost ?? 0n
        expect(2n * abs((cost + moved) * quantity - cost * (quantity - out)) <= quantity).toBe(true)
      }),
    )
  })

  it('revertir todo deja cada cuenta exactamente en cero', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        const entries = run(sequence, false)
        const reversals = entries.map((e) => expectOk(buildReversal(e, { reversedOn: '2026-02-01', reason: 'x' })))
        const { accounts, system } = expectOk(balancesOf([...entries, ...reversals], 'CLP'))
        for (const position of accounts.values()) expect(position).toEqual({ quantity: 0n, cost: 0n })
        for (const value of Object.values(system)) expect(value).toBe(0n)
      }),
    )
  })

  it('comprar y vender todo realiza exactamente lo recibido menos lo pagado', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(minor, minor), { minLength: 1, maxLength: 10 }), minor, (purchases, proceeds) => {
        let entries: JournalEntry[] = []
        const trade = (from: [AccountKey, bigint], to: [AccountKey, bigint]) => {
          const operation = transfer('own_transfer', from, to, [quote('USD', '950.37')])
          const { draft } = expectOk(buildOperation(operation, contextFrom(entries)))
          entries = [...entries, confirm(draft, entries.length + 1)]
          return realizedOf(draft.postings)
        }
        const [bought, paid] = purchases.reduce(([q, p], [quantity, price]) => [q + quantity, p + price], [0n, 0n])
        let realized = purchases.reduce(
          (sum, [quantity, price]) => sum + trade(['bank', price], ['dollars', quantity]),
          0n,
        )
        realized += trade(['dollars', bought], ['bank', proceeds])
        expect(realized).toBe(proceeds - paid)
      }),
    )
  })
})

describe('valorización y cobertura', () => {
  const position = { quantity: 10_000n, cost: 90_000n }

  it('la diferencia no realizada es valor menos costo y no genera asientos', () => {
    expect(expectOk(valuate(position, 'USD', 'CLP', quote('USD', '950')))).toEqual({
      value: { state: 'known', value: money('CLP', 95_000n) },
      unrealized: { state: 'known', value: money('CLP', 5_000n) },
    })
    const debt = { quantity: -10_000n, cost: -90_000n }
    expect(expectOk(valuate(debt, 'USD', 'CLP', quote('USD', '950'))).unrealized).toEqual({
      state: 'known',
      value: money('CLP', -5_000n),
    })
  })

  it('sin tasa o sin apertura es desconocida, no cero', () => {
    const missing = { state: 'unknown', reasons: ['fx_missing'] }
    const opening = { state: 'unknown', reasons: ['opening_unknown'] }
    expect(expectOk(valuate(position, 'USD', 'CLP', null))).toEqual({ value: missing, unrealized: missing })
    expect(expectOk(valuate(null, 'USD', 'CLP', quote('USD', '950')))).toEqual({ value: opening, unrealized: opening })
    expect(codeOf(valuate(position, 'USD', 'CLP', quote('USD', '0.9', 'EUR')))).toBe('fx_mismatch')
  })

  it('en la unidad de contabilización no hay diferencia', () => {
    const { unrealized } = expectOk(valuate({ quantity: 5n, cost: 5n }, 'CLP', 'CLP', null))
    expect(unrealized).toEqual({ state: 'known', value: money('CLP', 0n) })
  })

  it('un total con partes faltantes se informa como estimación', () => {
    const known = { state: 'known', value: money('CLP', 100n) } as const
    const gap = { state: 'unknown', reasons: ['fx_missing'] } as const
    const sum = (...parts: Parameters<typeof sumMeasured>[0]) => expectOk(sumMeasured(parts, 'CLP'))
    expect(sum(known, known)).toEqual({ state: 'known', value: money('CLP', 200n) })
    expect(sum(known, { ...gap, reasons: ['fx_missing'] })).toEqual({
      ...known,
      state: 'estimated',
      reasons: ['fx_missing'],
    })
    expect(sum({ ...gap, reasons: ['fx_missing'] }, { ...gap, reasons: ['fx_missing'] })).toEqual(gap)
    expect(sum()).toEqual({ state: 'known', value: money('CLP', 0n) })
  })

  it('no suma unidades ni asientos incompatibles', () => {
    expect(codeOf(sumMeasured([{ state: 'known', value: money('USD', 1n) }], 'CLP'))).toBe('unit_mismatch')
    expect(codeOf(balancesOf([{ bookUnit: 'USD', postings: [] }], 'CLP'))).toBe('unit_mismatch')
    const unresolved = {
      account: { kind: 'opening' },
      amount: money('CLP', 1n),
      bookAmount: money('CLP', 1n),
      fx: null,
    } as const
    expect(codeOf(balancesOf([{ bookUnit: 'CLP', postings: [unresolved] }], 'CLP'))).toBe('invalid_input')
  })
})

it('las cuentas de prueba tienen identificadores distintos', () => {
  expect(new Set<AccountId>(KEYS.map(idOf)).size).toBe(KEYS.length)
})
