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
  validateDraftStructure,
  valuate,
} from '@/domain/ledger'
import { divideRounded } from '@/domain/money'
import {
  ACCOUNTS,
  type AccountKey,
  codeOf,
  confirm,
  contextOf,
  entryId,
  expectOk,
  idOf,
  keyOf,
  knownMinor,
  quote,
  realizedOf,
  refund,
  refundOf,
  single,
  systemOf,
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
const ufRate = fc.integer({ min: 30_000, max: 45_000 }).map((n) => `${n}.55`)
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
  // La UF vale decenas de miles: así los pagos en pesos casi nunca tienen un equivalente exacto.
  rates: fc.tuple(rate, rate, ufRate),
})
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never

const isActive = (entry: JournalEntry) => entry.kind !== 'reversal' && entry.reversedBy === null
const refundsOf = (entries: readonly JournalEntry[], original: JournalEntry) =>
  entries.filter((e) => e.kind === 'refund' && isActive(e) && e.relatedEntryId === original.id)

/** Revierte como lo haría la base. Devuelve el código si el motor lo rechaza. */
function reverse(entries: readonly JournalEntry[], target: JournalEntry): JournalEntry[] | string {
  const id = entryId(entries.length + 1)
  const result = buildReversal(
    target,
    { reversedOn: '2026-02-01', reason: 'Corrección' },
    { accounts: contextFrom(entries).accounts, hasActiveRefunds: refundsOf(entries, target).length > 0 },
  )
  if (!result.ok) return result.error.code
  return [
    ...entries.map((e) => (e.id === target.id ? { ...e, reversedBy: id } : e)),
    { ...result.value, id, reversedBy: null, recordedAt: '2026-02-01T12:00:00Z' },
  ]
}

const portionOf = ({ intent }: JournalEntry) =>
  intent?.type === 'refund' ? BigInt(intent.historicalPortion?.amount.minor ?? 0) : 0n
const expenseOf = (entry: JournalEntry) => systemOf(entry.postings, 'expense')

/** Ejecuta pasos arbitrarios y descarta solo los que no aplican, como devolver sin una compra previa. */
function run(steps: readonly Step[], onRejected?: (code: string) => void): JournalEntry[] {
  let entries: JournalEntry[] = []
  for (const s of steps) {
    const fx = [quote('USD', s.rates[0]), quote('EUR', s.rates[1]), quote('CLF', s.rates[2])]
    if (s.type === 'reversal') {
      const target = entries.filter(isActive)[s.pick % Math.max(entries.filter(isActive).length, 1)]
      if (target === undefined) continue
      const next = reverse(entries, target)
      if (typeof next === 'string') onRejected?.(next)
      else entries = next
      continue
    }
    let context = contextFrom(entries)
    let operation = single('expense', s.key, s.amount, fx)
    if (s.type === 'income') operation = single('income', s.key, s.amount, fx)
    if (s.type === 'own_transfer' || s.type === 'debt_payment') {
      const to = s.type === 'own_transfer' ? s.other : s.debt
      if (s.asset === to) continue
      const same = ACCOUNTS[s.asset].unit === ACCOUNTS[to].unit
      // Las liquidaciones UF/CLP usan la publicación oficial y la cantidad de UF más cercana a los pesos pagados.
      const indexed = ACCOUNTS[s.asset].unit === 'CLP' && ACCOUNTS[to].unit === 'CLF'
      const paid = s.amount + 10n
      const into = same
        ? s.amount
        : indexed
          ? divideRounded(paid * 1_000_000n, BigInt(s.rates[2].replace('.', '')))
          : s.second
      const out = indexed ? paid : s.amount
      operation = transfer(s.type, [s.asset, out], [to, into], fx, s.fee)
    }
    if (s.type === 'refund') {
      const purchases = entries.filter((e) => e.kind === 'expense' && isActive(e))
      const entry = purchases[s.pick % Math.max(purchases.length, 1)]
      const account = entry?.postings[0]?.account
      if (entry === undefined || account?.kind !== 'account') continue
      const previous = refundsOf(entries, entry)
      const done = previous.reduce((sum, e) => sum + portionOf(e), 0n)
      const left = abs(BigInt(entry.postings[0]?.amount.minor ?? 0)) - done
      if (left === 0n) continue
      // `Math.min` no admite `bigint`.
      const [amount = left] = [s.amount, left].sort((a, b) => (a < b ? -1 : 1))
      const credited = -previous.reduce((sum, e) => sum + expenseOf(e), 0n)
      context = contextFrom(entries, { refundOf: refundOf(entry, done, credited) })
      // A veces se liquida en otra cuenta y otra moneda, por un importe sin relación con la porción original.
      const unit = ACCOUNTS[keyOf(account.id)].unit
      const abroad = unit !== 'CLF' && ACCOUNTS[s.asset].unit !== unit
      operation = abroad
        ? refund(s.asset, s.second, entry.id, fx, money(unit, amount))
        : refund(keyOf(account.id), amount, entry.id, fx)
    }
    const { draft, unmeasuredFx } = expectOk(buildOperation(operation, { ...context, officialQuotes: fx }))
    expect(unmeasuredFx).toEqual([])
    expectOk(validateDraft(draft, { ...context, officialQuotes: fx }))
    entries.push(confirm(draft, entries.length + 1))
  }
  return entries
}

describe('secuencias arbitrarias de operaciones', () => {
  const steps = fc.array(step, { minLength: 1, maxLength: 25 })

  it('cada asiento cumple el contrato y las invariantes, y la ecuación contable cuadra', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        const entries = run(sequence)
        for (const { id, reverses, reversedBy, recordedAt, ...draft } of entries) {
          if (draft.kind === 'reversal') continue
          expect(JournalDraftSchema.safeParse(draft).success).toBe(true)
          expect(codeOf(validateDraftStructure(draft as never, unitOf))).toBe('ok')
        }
        const balances = expectOk(balancesOf(entries, 'CLP'))
        const netWorth = [...balances.accounts.values()].reduce((sum, { cost }) => sum + cost, 0n)
        const result = expectOk(resultOf(balances, 'CLP'))
        // Patrimonio a costo = ingresos − gastos + diferencias realizadas (sin aperturas en esta secuencia).
        expect(netWorth).toBe(
          knownMinor(result.income) -
            knownMinor(result.expense) +
            knownMinor(result.fxRealized) +
            knownMinor(result.ufRealized) +
            knownMinor(result.ufRounding),
        )
      }),
      { numRuns: 300 },
    )
  })

  it('también con reversiones en cualquier orden, un saldo vacío no conserva costo ni el costo contradice su signo', () => {
    const codes = new Set<string>()
    fc.assert(
      fc.property(steps, (sequence) => {
        const entries = run(sequence, (code) => codes.add(code))
        for (const { quantity, cost } of expectOk(balancesOf(entries, 'CLP')).accounts.values()) {
          if (quantity === 0n) expect(cost).toBe(0n)
          else expect(cost === 0n || cost > 0n === quantity > 0n).toBe(true)
        }
      }),
      { numRuns: 500 },
    )
    // La única causa de rechazo es dejar devoluciones sin gasto o un costo imposible.
    expect([...codes]).toEqual(['not_reversible'])
  })

  it('un gasto totalmente devuelto queda en cero, aunque se reviertan devoluciones intermedias', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        const entries = run(sequence)
        for (const original of entries.filter((e) => e.kind === 'expense' && isActive(e))) {
          const refunds = refundsOf(entries, original)
          const spent = abs(BigInt(original.postings[0]?.amount.minor ?? 0))
          const left = refunds.reduce((sum, e) => sum - portionOf(e), spent)
          const expense = [original, ...refunds].reduce((sum, e) => sum + expenseOf(e), 0n)
          expect(expense >= 0n).toBe(true)
          expect(left >= 0n).toBe(true)
          if (left === 0n) expect(expense).toBe(0n)
        }
      }),
      { numRuns: 500 },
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

  it('revertir todo, de lo más reciente a lo más antiguo, siempre se puede y deja cada cuenta en cero', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        let entries = run(sequence.filter((s) => s.type !== 'reversal'))
        for (const target of entries.toReversed()) {
          const next = reverse(entries, target)
          if (typeof next === 'string') throw new Error(next)
          entries = next
        }
        const { accounts, system } = expectOk(balancesOf(entries, 'CLP'))
        for (const position of accounts.values()) expect(position).toEqual({ quantity: 0n, cost: 0n })
        for (const value of Object.values(system)) expect(value).toBe(0n)
      }),
    )
  })

  it('revertir una compra después de venderlo todo corrige la diferencia realizada al costo de las demás', () => {
    const trade = fc.record({ quantity: minor, price: minor })
    fc.assert(
      fc.property(trade, trade, minor, fc.boolean(), (first, second, proceeds, undoFirst) => {
        let entries: JournalEntry[] = []
        const post = (from: [AccountKey, bigint], to: [AccountKey, bigint]) => {
          const operation = transfer('own_transfer', from, to, [quote('USD', '950.37')])
          entries.push(confirm(expectOk(buildOperation(operation, contextFrom(entries))).draft, entries.length + 1))
        }
        const [undone, kept] = undoFirst ? [first, second] : [second, first]
        post(['bank', first.price], ['dollars', first.quantity])
        post(['bank', second.price], ['dollars', second.quantity])
        // Se vende justo lo que queda tras deshacer una de las compras.
        post(['dollars', kept.quantity], ['bank', proceeds])
        const target = entries[undoFirst ? 0 : 1]
        if (target === undefined) throw new Error('falta la compra')
        entries = reverse(entries, target) as JournalEntry[]
        const balances = expectOk(balancesOf(entries, 'CLP'))
        expect(balances.accounts.get(idOf('dollars'))).toEqual({ quantity: 0n, cost: 0n })
        expect(knownMinor(expectOk(resultOf(balances, 'CLP')).fxRealized)).toBe(proceeds - kept.price)
        expect(undone.quantity > 0n).toBe(true)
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
    expect(expectOk(valuate(position, 'USD', 'CLP', quote('USD', '950'), '2026-01-15'))).toMatchObject({
      value: { state: 'known', value: money('CLP', 95_000n) },
      unrealized: { state: 'known', value: money('CLP', 5_000n) },
    })
    const debt = { quantity: -10_000n, cost: -90_000n }
    expect(expectOk(valuate(debt, 'USD', 'CLP', quote('USD', '950'), '2026-01-15')).unrealized).toEqual({
      state: 'known',
      value: money('CLP', -5_000n),
    })
  })

  it('sin tasa o sin apertura es desconocida, no cero', () => {
    const missing = { state: 'unknown', reasons: ['fx_missing'] }
    const opening = { state: 'unknown', reasons: ['opening_unknown'] }
    expect(expectOk(valuate(position, 'USD', 'CLP', null, '2026-01-15'))).toMatchObject({
      value: missing,
      unrealized: missing,
    })
    expect(expectOk(valuate(null, 'USD', 'CLP', quote('USD', '950'), '2026-01-15'))).toMatchObject({
      value: opening,
      unrealized: opening,
    })
    expect(codeOf(valuate(position, 'USD', 'CLP', quote('USD', '0.9', 'EUR'), '2026-01-15'))).toBe('fx_mismatch')
  })

  it('en la unidad de contabilización no hay diferencia', () => {
    const { unrealized } = expectOk(valuate({ quantity: 5n, cost: 5n }, 'CLP', 'CLP', null, '2026-01-15'))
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
