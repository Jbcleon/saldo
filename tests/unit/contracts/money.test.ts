import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { FxQuoteSchema, MoneySchema, money, PositiveMoneySchema, toDecimalString, UNIT_CODES, UNITS } from '@/contracts'

const MAX = 2n ** 63n - 1n

describe('Money', () => {
  it('conserva cualquier importe de 64 bits al pasar por JSON', () => {
    fc.assert(
      fc.property(fc.constantFrom(...UNIT_CODES), fc.bigInt({ min: -MAX, max: MAX }), (unit, minor) => {
        const value = money(unit, minor)
        const back = MoneySchema.parse(JSON.parse(JSON.stringify(value)))
        expect(back).toEqual(value)
        expect(BigInt(back.minor)).toBe(minor)
        expect(BigInt(toDecimalString(back).replace('.', ''))).toBe(minor)
      }),
    )
  })

  it.each([
    ['CLP', 15990n, '15990'],
    ['USD', -5n, '-0.05'],
    ['USD', -1050n, '-10.50'],
    ['CLF', 123456n, '12.3456'],
    ['CLF', 0n, '0.0000'],
  ] as const)('%s %s se escribe %s', (unit, minor, text) => {
    expect(toDecimalString(money(unit, minor))).toBe(text)
  })

  it.each([
    ['un number', { unit: 'CLP', scale: 0, minor: 100 }],
    ['decimales', { unit: 'USD', scale: 2, minor: '10.5' }],
    ['cero negativo', { unit: 'CLP', scale: 0, minor: '-0' }],
    ['ceros a la izquierda', { unit: 'CLP', scale: 0, minor: '007' }],
    ['texto', { unit: 'CLP', scale: 0, minor: 'abc' }],
    ['fuera de rango', { unit: 'CLP', scale: 0, minor: (MAX + 1n).toString() }],
    ['una escala ajena a la unidad', { unit: 'CLP', scale: 2, minor: '100' }],
    ['una unidad desconocida', { unit: 'XXX', scale: 0, minor: '100' }],
    ['campos adicionales', { unit: 'CLP', scale: 0, minor: '100', amount: 100 }],
  ])('rechaza %s', (_, value) => {
    expect(MoneySchema.safeParse(value).success).toBe(false)
  })

  it('rechaza importes no positivos donde se espera una magnitud', () => {
    expect(PositiveMoneySchema.safeParse(money('CLP', 1n)).success).toBe(true)
    expect(PositiveMoneySchema.safeParse(money('CLP', 0n)).success).toBe(false)
    expect(PositiveMoneySchema.safeParse(money('CLP', -1n)).success).toBe(false)
  })

  it('trata la UF como unidad reajustable con cuatro decimales', () => {
    expect(UNITS.CLF).toEqual({ scale: 4, kind: 'index' })
  })
})

describe('FxQuote', () => {
  const fx = { base: 'USD', quote: 'CLP', rate: '950.1', date: '2026-01-15', source: 'manual', reference: null }
  it.each([
    ['válida', fx, true],
    ['cero', { ...fx, rate: '0.00' }, false],
    ['negativa', { ...fx, rate: '-1' }, false],
    ['notación científica', { ...fx, rate: '1e3' }, false],
    ['number', { ...fx, rate: 950.1 }, false],
    ['misma unidad', { ...fx, quote: 'USD' }, false],
    ['fecha inexistente', { ...fx, date: '2026-02-30' }, false],
  ])('%s', (_, value, valid) => {
    expect(FxQuoteSchema.safeParse(value).success).toBe(valid)
  })
})
