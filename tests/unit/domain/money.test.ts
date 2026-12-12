import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { money, UNIT_CODES, UNITS } from '@/contracts'
import { Fault } from '@/domain/fault'
import { allocate, convert, divideRounded, effectiveQuote, moneyOf, negate, split } from '@/domain/money'
import { ALLOCATION, ROUNDING } from '../../cases/rounding'
import { quote } from './support'

const MAX = 2n ** 63n - 1n
const abs = (n: bigint) => (n < 0n ? -n : n)
const total = (parts: readonly bigint[]) => parts.reduce((a, b) => a + b, 0n)
const amount = fc.bigInt({ min: -MAX, max: MAX })

const codeThrown = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    if (error instanceof Fault) return error.code
    throw error
  }
  return 'ok'
}

describe('redondeo', () => {
  it.each(ROUNDING)('$num / $den → $expected', ({ num, den, expected }) => {
    expect(divideRounded(num, den)).toBe(expected)
  })

  it('elige el entero más cercano, aleja de cero los empates y es simétrico en el signo', () => {
    fc.assert(
      fc.property(amount, fc.bigInt({ min: 1n, max: 10n ** 24n }), (num, den) => {
        const rounded = divideRounded(num, den)
        const distance = 2n * abs(rounded * den - num)
        expect(distance <= den).toBe(true)
        if (distance === den) expect(abs(rounded * den) > abs(num)).toBe(true)
        expect(divideRounded(-num, den)).toBe(-rounded)
      }),
    )
  })

  it('rechaza un denominador que no es positivo', () => {
    expect(codeThrown(() => divideRounded(1n, 0n))).toBe('invalid_input')
    expect(codeThrown(() => divideRounded(1n, -2n))).toBe('invalid_input')
  })
})

describe('reparto', () => {
  it.each(Object.entries(ALLOCATION))('%s', (_, c) => {
    expect(allocate(c.total, c.weights)).toEqual(c.expected)
  })

  it('conserva el total, no se desvía una unidad de lo exacto y respeta el orden de los residuos', () => {
    const weights = fc.array(fc.bigInt({ min: 0n, max: 10n ** 12n }), { minLength: 1, maxLength: 60 })
    fc.assert(
      fc.property(amount, weights, fc.nat(), (value, drawn, position) => {
        // Garantiza un peso positivo sin descartar casos.
        const w = drawn.with(position % drawn.length, 1n + (drawn[position % drawn.length] ?? 0n))
        const sum = total(w)
        const parts = allocate(value, w)
        expect(total(parts)).toBe(value)
        expect(allocate(-value, w)).toEqual(parts.map((part) => -part))
        const details = parts.map((part, i) => {
          const exact = abs(value) * (w[i] ?? 0n)
          return { extra: abs(part) - exact / sum, remainder: exact % sum, weight: w[i] }
        })
        for (const [i, a] of details.entries()) {
          expect(a.extra === 0n || a.extra === 1n).toBe(true)
          if (a.weight === 0n) expect(parts[i]).toBe(0n)
          for (const [j, b] of details.entries()) {
            if (a.extra > b.extra) {
              expect(a.remainder > b.remainder || (a.remainder === b.remainder && i < j)).toBe(true)
            }
          }
        }
      }),
    )
  })

  it.each([
    ['sin partes', []],
    ['solo pesos cero', [0n, 0n]],
    ['un peso negativo', [2n, -1n]],
  ])('rechaza %s', (_, weights) => {
    expect(codeThrown(() => allocate(10n, weights))).toBe('invalid_input')
  })

  it('divide importes con su unidad', () => {
    expect(split(money('USD', 1_000n), [1n, 1n, 1n])).toEqual([
      money('USD', 334n),
      money('USD', 333n),
      money('USD', 333n),
    ])
  })
})

describe('conversión', () => {
  it.each([
    ['USD', 1_005n, '950.10', 'CLP', 9_549n],
    ['USD', 100n, '950.50', 'CLP', 951n],
    ['USD', -100n, '950.50', 'CLP', -951n],
    ['CLF', 123_456n, '39000.55', 'CLP', 481_485n],
    ['CLP', 950_000n, '0.001052631579', 'USD', 100_000n],
    ['JPY', 1n, '0.0062', 'USD', 1n],
    ['ARS', 1n, '0.6', 'CLP', 0n],
  ] as const)('%s %s a %s son %s %s', (base, minor, rate, unit, expected) => {
    expect(convert(money(base, minor), quote(base, rate, unit))).toEqual(money(unit, expected))
  })

  it('queda a lo sumo a media unidad menor del valor exacto, con cualquier signo', () => {
    const rate = fc.tuple(fc.bigInt({ min: 1n, max: 10n ** 6n }), fc.bigInt({ min: 0n, max: 10n ** 12n - 1n }))
    fc.assert(
      fc.property(
        fc.constantFrom(...UNIT_CODES),
        fc.constantFrom(...UNIT_CODES),
        // 10^8 × 10^6 × 10^4 cabe en 64 bits.
        fc.bigInt({ min: -(10n ** 8n), max: 10n ** 8n }),
        rate,
        (base, unit, minor, [integer, decimals]) => {
          const text = `${integer}.${decimals.toString().padStart(12, '0')}`
          const converted = BigInt(convert(money(base, minor), quote(base, text, unit)).minor)
          const den = 10n ** BigInt(12 + UNITS[base].scale)
          const num = minor * (integer * 10n ** 12n + decimals) * 10n ** BigInt(UNITS[unit].scale)
          expect(2n * abs(converted * den - num) <= den).toBe(true)
        },
      ),
    )
  })

  it('nunca invierte una tasa ni acepta la de otra unidad', () => {
    expect(codeThrown(() => convert(money('CLP', 100n), quote('USD', '950')))).toBe('fx_mismatch')
  })

  it('informa el desborde en vez de truncar', () => {
    expect(codeThrown(() => convert(money('USD', MAX), quote('USD', '950')))).toBe('out_of_range')
    expect(codeThrown(() => moneyOf('CLP', MAX + 1n))).toBe('out_of_range')
    expect(negate(money('CLP', MAX))).toEqual(money('CLP', -MAX))
    expect(negate(money('CLP', 0n))).toEqual(money('CLP', 0n))
  })
})

describe('tasa efectiva', () => {
  const effective = (from: bigint, to: bigint) =>
    effectiveQuote(money('USD', from), money('CLP', to), '2026-01-15', null)

  it.each([
    [10_000n, 95_000n, '950'],
    [1_005n, 9_549n, '950.149253731343'],
    [3_000_000_000n, 1n, '0.000000033333'],
  ])('%s centavos por %s pesos', (from, to, rate) => {
    expect(effective(from, to)).toMatchObject({ rate, source: 'operation', base: 'USD', quote: 'CLP' })
  })

  it('reproduce exactamente ambos importes', () => {
    // Dentro de los 12 dígitos enteros que admite una tasa.
    const [dollars, pesos] = [fc.bigInt({ min: 1n, max: 10n ** 12n }), fc.bigInt({ min: 1n, max: 10n ** 9n })]
    fc.assert(
      fc.property(dollars, pesos, (from, to) => {
        expect(convert(money('USD', from), effective(from, to))).toEqual(money('CLP', to))
      }),
    )
  })

  it('falla si la precisión no alcanza o un importe no es positivo', () => {
    expect(codeThrown(() => effective(MAX, MAX - 1n))).toBe('out_of_range')
    expect(codeThrown(() => effective(1n, 10n ** 10n))).toBe('out_of_range')
    expect(codeThrown(() => effective(0n, 1n))).toBe('out_of_range')
    expect(codeThrown(() => effective(1n, 0n))).toBe('out_of_range')
  })
})
