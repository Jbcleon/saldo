import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { money, RecordOperationSchema } from '@/contracts'
import { balancesOf, buildOperation, buildReversal, resultOf } from '@/domain/ledger'
import {
  bookOf,
  confirm,
  contextOf,
  expectOk,
  idOf,
  installment,
  knownMinor,
  quote,
  single,
  systemOf,
  transfer,
} from './support'

const minorOf = (from: { minor: string }) => BigInt(from.minor)
/** Pesos de una cantidad de UF, calculados aquí sin usar el motor. */
const pesosOf = (uf: bigint, rate: bigint) => (2n * uf * rate + 1_000_000n) / 2_000_000n
const rate = fc.bigInt({ min: 3_000_000n, max: 6_000_000n })
const fxOf = (cents: bigint) => quote('CLF', `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`)
const charge = fc.option(fc.bigInt({ min: 1n, max: 300_000n }), { nil: undefined })
const charges = fc
  .record({ interest: charge, fees: charge, insurance: charge })
  .filter((all) => Object.values(all).some((value) => value !== undefined))
const sumOf = (all: Record<string, bigint | undefined>) =>
  Object.values(all).reduce<bigint>((a, b) => a + (b ?? 0n), 0n)
const ROLES = ['interest', 'fees', 'insurance'] as const

describe('cuota de un crédito', () => {
  it('en pesos, la deuda baja solo el capital y el gasto es solo lo demás', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10_000_000n }), charges, (principal, all) => {
        const paid = principal + sumOf(all)
        const { draft } = expectOk(buildOperation(installment(['bank', paid], ['loan', principal], all), contextOf()))
        expect(bookOf(draft.postings, 'bank')).toBe(-paid)
        expect(bookOf(draft.postings, 'loan')).toBe(principal)
        for (const role of ROLES) expect(systemOf(draft.postings, role)).toBe(all[role] ?? 0n)
        expect(systemOf(draft.postings, 'expense')).toBe(0n)
      }),
      { numRuns: 500 },
    )
  })

  it('en UF, cada parte queda a menos de dos pesos de su valor y el redondeo no supera el de un pago simple', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 5_000_000n }), charges, rate, (principal, all, cents) => {
        const total = principal + sumOf(all)
        const fx = fxOf(cents)
        const context = contextOf({}, { officialQuotes: [fx] })
        const whole = pesosOf(total, cents)
        const { draft } = expectOk(
          buildOperation(installment(['bank', whole], ['mortgage', principal], all, [fx]), context),
        )
        expect(bookOf(draft.postings, 'mortgage')).toBe(pesosOf(principal, cents))
        for (const role of ROLES) {
          const exact = (all[role] ?? 0n) * cents
          const error = systemOf(draft.postings, role) * 1_000_000n - exact
          expect(error < 2_000_000n && error > -2_000_000n).toBe(true)
        }
        // Se pagaron justo los pesos del total: no queda nada que redondear.
        expect(systemOf(draft.postings, 'rounding_loss') + systemOf(draft.postings, 'rounding_gain')).toBe(0n)
        expect(draft.postings.reduce((sum, { bookAmount }) => sum + minorOf(bookAmount), 0n)).toBe(0n)
      }),
      { numRuns: 500 },
    )
  })

  it('al pagar todas las cuotas la deuda queda en cero y cada peso pagado se explica una vez', () => {
    const row = fc.tuple(fc.bigInt({ min: 1n, max: 500_000n }), charges, rate)
    fc.assert(
      fc.property(fc.array(row, { minLength: 1, maxLength: 12 }), rate, (rows, opened) => {
        const fx = fxOf(opened)
        const debt = rows.reduce((sum, [principal]) => sum + principal, 0n)
        const opening = buildOperation(
          single('expense', 'mortgage', debt, [fx]),
          contextOf({}, { officialQuotes: [fx] }),
        )
        const entries = [confirm(expectOk(opening).draft)]
        const debtCost = -bookOf(entries[0]?.postings ?? [], 'mortgage')
        let paid = 0n
        for (const [principal, all, cents] of rows) {
          const out = pesosOf(principal + sumOf(all), cents)
          const today = fxOf(cents)
          const position = expectOk(balancesOf(entries, 'CLP')).accounts.get(idOf('mortgage')) ?? null
          const context = contextOf({ mortgage: position }, { officialQuotes: [today] })
          const built = buildOperation(installment(['bank', out], ['mortgage', principal], all, [today]), context)
          entries.push(confirm(expectOk(built).draft, entries.length + 1))
          paid += out
        }
        const balances = expectOk(balancesOf(entries, 'CLP'))
        expect(balances.accounts.get(idOf('mortgage'))).toEqual({ quantity: 0n, cost: 0n })
        const { system } = balances
        const cost = system.interest + system.fees + system.insurance
        const result = expectOk(resultOf(balances, 'CLP'))
        expect(paid).toBe(debtCost + cost - knownMinor(result.ufRealized) - knownMinor(result.ufRounding))
        expect(knownMinor(result.expense)).toBe(debtCost + cost)
      }),
      { numRuns: 200 },
    )
  })

  it('revertirla devuelve la deuda y anula el gasto', () => {
    const operation = installment(['bank', 100n], ['loan', 70n], { interest: 20n, insurance: 10n })
    const entry = confirm(expectOk(buildOperation(operation, contextOf())).draft)
    const context = { accounts: contextOf({ loan: { quantity: 70n, cost: 70n } }).accounts, hasActiveRefunds: false }
    const reversal = expectOk(buildReversal(entry, { reversedOn: '2026-01-16', reason: 'Error' }, context))
    const balances = expectOk(balancesOf([entry, reversal], 'CLP'))
    expect(balances.accounts.get(idOf('loan'))).toEqual({ quantity: 0n, cost: 0n })
    expect(Object.values(balances.system).every((sum) => sum === 0n)).toBe(true)
  })

  it('sin cargos, el asiento y la intención son los mismos que antes', () => {
    const plain = transfer('debt_payment', ['bank', 100n], ['loan', 100n])
    const { draft } = expectOk(buildOperation(plain, contextOf()))
    expect(draft.postings).toHaveLength(2)
    expect(JSON.stringify(draft.intent)).not.toContain('charges')
    const empty = { interest: null, fees: null, insurance: null }
    expect(RecordOperationSchema.safeParse({ ...plain, charges: empty }).success).toBe(false)
    const own = { ...transfer('own_transfer', ['bank', 100n], ['savings', 90n]) }
    const charged = { ...own, charges: { ...empty, interest: money('CLP', 10n) } }
    expect(RecordOperationSchema.safeParse(charged).success).toBe(false)
  })
})
