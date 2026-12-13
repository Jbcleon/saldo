import fc from 'fast-check'
import { expect, it, vi } from 'vitest'
import { type CategoryId, JournalDraftSchema, money, UNIT_CODES, UNITS } from '@/contracts'
import { balancesOf, buildOperation, buildReversal, classify, valuate } from '@/domain/ledger'
import { carryingValue } from '@/domain/ledger/position'
import { allocate, convert, divideRounded } from '@/domain/money'
import {
  type AccountKey,
  bookOf,
  confirm,
  contextOf,
  expectOk,
  idOf,
  quote,
  realizedOf,
  refund,
  refundOf,
  single,
  systemOf,
  transfer,
} from './support'

const abs = (n: bigint) => (n < 0n ? -n : n)
// Miles de casos por propiedad: con el equipo cargado superan los 5 segundos habituales sin que nada falle.
vi.setConfig({ testTimeout: 30_000 })
const opts = { seed: 467801, numRuns: 3000 }
const max = 2n ** 63n - 1n

it('redondeo racional exhaustivo con ambos signos y empates', () => {
  for (let n = -200n; n <= 200n; n++)
    for (let d = 1n; d <= 100n; d++) {
      // Search nearest candidate; tie winner has greatest magnitude. Independent of quotient rounding formula.
      let best = n / d
      for (const candidate of [best - 1n, best + 1n]) {
        const a = abs(candidate * d - n),
          b = abs(best * d - n)
        if (a < b || (a === b && abs(candidate) > abs(best))) best = candidate
      }
      expect(divideRounded(n, d)).toBe(best)
    }
})

it('P02 full-range residual allocation: conservation, bound, zero weights, tie order', () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: -max, max }),
      fc.array(fc.bigInt({ min: 0n, max }), { minLength: 1, maxLength: 30 }),
      (total, raw) => {
        const w = [(raw[0] ?? 0n) + 1n, ...raw.slice(1)],
          sum = w.reduce((a, b) => a + b, 0n)
        const out = allocate(total, w)
        expect(out.reduce((a, b) => a + b, 0n)).toBe(total)
        for (let i = 0; i < w.length; i++) {
          expect(abs((out[i] ?? 0n) * sum - total * (w[i] ?? 0n)) < sum).toBe(true)
          if (w[i] === 0n) expect(out[i]).toBe(0n)
        }
        expect(allocate(-total, w)).toEqual(out.map((n) => -n))
      },
    ),
    opts,
  )
})

it('P03 all unit scales: exact decimal conversion within half a minor unit', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...UNIT_CODES),
      fc.constantFrom(...UNIT_CODES),
      fc.bigInt({ min: -100000000n, max: 100000000n }),
      fc.bigInt({ min: 1n, max: 999999999999n }),
      (base, target, quantity, rate) => {
        const text = `0.${rate.toString().padStart(12, '0')}`
        const result = BigInt(convert(money(base, quantity), quote(base, text, target)).minor)
        const denominator = 10n ** BigInt(12 + UNITS[base].scale)
        const numerator = quantity * rate * 10n ** BigInt(UNITS[target].scale)
        expect(2n * abs(result * denominator - numerator) <= denominator).toBe(true)
      },
    ),
    opts,
  )
})

it('P04 generated acquisitions, partial use, own transfers with fees, liquidation and complete reverse', () => {
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.bigInt({ min: 100n, max: 100000n }), fc.integer({ min: 100, max: 2000 })), {
        minLength: 2,
        maxLength: 10,
      }),
      (lots) => {
        let entries: ReturnType<typeof confirm>[] = [],
          q = 0n,
          initialCost = 0n
        const context = () => {
          const b = expectOk(balancesOf(entries, 'CLP'))
          return contextOf(
            Object.fromEntries(
              ['dollars', 'dollarSavings', 'bank'].map((key) => [
                key,
                b.accounts.get(idOf(key as AccountKey)) ?? { quantity: 0n, cost: 0n },
              ]),
            ),
          )
        }
        const post = (op: Parameters<typeof buildOperation>[0]) => {
          const built = expectOk(buildOperation(op, context()))
          expect(JournalDraftSchema.safeParse(built.draft).success).toBe(true)
          entries.push(confirm(built.draft, entries.length + 1))
          return built.draft
        }
        for (const [amount, rate] of lots) {
          const e = post(single('income', 'dollars', amount, [quote('USD', String(rate))]))
          q += amount
          initialCost += bookOf(e.postings, 'dollars')
        }
        const moved = q / 3n
        post(transfer('own_transfer', ['dollars', moved], ['dollarSavings', moved], [quote('USD', '950')], 1n))
        const expense = post(single('expense', 'dollarSavings', moved, [quote('USD', '875')]))
        post(transfer('own_transfer', ['dollars', q - moved - 1n], ['bank', 123456n], [quote('USD', '1100')]))
        const b = expectOk(balancesOf(entries, 'CLP'))
        expect(b.accounts.get(idOf('dollars'))).toEqual({ quantity: 0n, cost: 0n })
        expect(b.accounts.get(idOf('dollarSavings'))).toEqual({ quantity: 0n, cost: 0n })
        // External proceeds less original cost less cash expense: fees and expense must reconcile to the gain.
        const ordinary = entries.reduce(
          (s, e) => s + systemOf(e.postings, 'expense') + systemOf(e.postings, 'fees'),
          0n,
        )
        expect(entries.reduce((s, e) => s + realizedOf(e.postings), 0n)).toBe(123456n + ordinary - initialCost)
        const targets = [...entries].reverse()
        for (const target of targets) {
          const reversed = expectOk(
            buildReversal(
              target,
              { reversedOn: '2026-02-01', reason: 'Auditoría sintética' },
              { accounts: context().accounts, hasActiveRefunds: false },
            ),
          )
          entries.push({
            ...reversed,
            id: confirm(expense, entries.length + 1).id,
            reversedBy: null,
            recordedAt: '2026-02-01T00:00:00Z',
          })
        }
        const zero = expectOk(balancesOf(entries, 'CLP'))
        for (const p of zero.accounts.values()) expect(p).toEqual({ quantity: 0n, cost: 0n })
        for (const n of Object.values(zero.system)) expect(n).toBe(0n)
      },
    ),
    { ...opts, numRuns: 1000 },
  )
})

it('P05 arbitrary partial refunds fully cancel historical expense even at unrelated settlement rates', () => {
  fc.assert(
    fc.property(
      fc.array(fc.bigInt({ min: 1n, max: 10000n }), { minLength: 1, maxLength: 15 }),
      fc.integer({ min: 1, max: 2000 }),
      fc.integer({ min: 1, max: 2000 }),
      (parts, bought, settled) => {
        const total = parts.reduce((a, b) => a + b, 0n)
        const original = confirm(
          expectOk(buildOperation(single('expense', 'dollars', total, [quote('USD', String(bought))]), contextOf()))
            .draft,
        )
        let done = 0n,
          credited = 0n
        for (const part of parts) {
          const e = expectOk(
            buildOperation(
              refund('dollars', part, original.id, [quote('USD', String(settled))]),
              contextOf({}, { refundOf: refundOf(original, done, credited) }),
            ),
          ).draft
          done += part
          credited -= systemOf(e.postings, 'expense')
        }
        expect(credited).toBe(systemOf(original.postings, 'expense'))
      },
    ),
    opts,
  )
})

it('P06 weighted cost handles sign crossings and always removes all old cost on complete consumption', () => {
  fc.assert(
    fc.property(fc.bigInt({ min: 1n, max }), fc.bigInt({ min: 0n, max }), fc.boolean(), (q, c, negative) => {
      const s = negative ? -1n : 1n
      expect(
        carryingValue({ quantity: s * q, cost: s * c }, -s * q, () => {
          throw Error('No spot needed')
        }),
      ).toBe(-s * c)
      const opened = carryingValue({ quantity: s * q, cost: s * c }, -s * (q + 1n), (n) => n * 10n)
      expect(opened).toBe(-s * c - s * 10n)
    }),
    opts,
  )
})

it('P07 valuation is pure and missing quotes/openings remain unknown', () => {
  fc.assert(
    fc.property(fc.bigInt({ min: 0n, max: 10000000n }), (q) => {
      const p = { quantity: q, cost: q * 9n },
        before = { ...p }
      expect(expectOk(valuate(p, 'USD', 'CLP', null, '2026-01-15')).value.state).toBe('unknown')
      expect(expectOk(valuate(null, 'USD', 'CLP', quote('USD', '950'), '2026-01-15')).value.state).toBe('unknown')
      expect(p).toEqual(before)
      const v = expectOk(valuate(p, 'USD', 'CLP', quote('USD', '1000'), '2026-01-15'))
      expect(v.unrealized).toEqual({ state: 'known', value: money('CLP', q) })
    }),
    opts,
  )
})

it('P08 classification partitions exactly the historical expense and cannot mutate ledger entries', () => {
  fc.assert(
    fc.property(fc.array(fc.bigInt({ min: 1n, max: 100000n }), { minLength: 1, maxLength: 30 }), (parts) => {
      const total = parts.reduce((a, b) => a + b, 0n)
      const original = confirm(
        expectOk(
          buildOperation(
            single('expense', 'dollars', total, [quote('USD', '950.50')]),
            contextOf({ dollars: { quantity: total, cost: total * 9n } }),
          ),
        ).draft,
      )
      const before = JSON.stringify(original)
      const shares = expectOk(
        classify(
          original,
          parts.map((n, i) => ({
            categoryId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}` as CategoryId,
            amount: money('USD', n),
          })),
        ),
      )
      expect(shares.reduce((a, b) => a + BigInt(b.book.minor), 0n)).toBe(systemOf(original.postings, 'expense'))
      expect(shares.reduce((a, b) => a + BigInt(b.amount.minor), 0n)).toBe(total)
      expect(JSON.stringify(original)).toBe(before)
    }),
    opts,
  )
})
