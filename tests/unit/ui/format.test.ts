import { describe, expect, it } from 'vitest'
import { formatDay, formatMoney } from '@/components/ui/format'
import { money } from '@/contracts'

const spaces = (text: string) => text.replace(/\s/g, ' ')

describe('formato es-CL', () => {
  it('CLP no lleva decimales y conserva todos los dígitos sobre 2^53', () => {
    expect(formatMoney(money('CLP', 1_482_350n))).toBe('$1.482.350')
    expect(formatMoney(money('CLP', 9_007_199_254_740_993n))).toBe('$9.007.199.254.740.993')
  })
  it('respeta la escala de cada unidad', () => {
    expect(spaces(formatMoney(money('USD', 125_005n)))).toBe('US$1.250,05')
    expect(spaces(formatMoney(money('CLF', 12_345_678n)))).toBe('UF 1.234,5678')
  })
  it('marca el signo solo cuando se pide', () => {
    expect(formatMoney(money('CLP', 500n), { sign: true })).toBe('+$500')
    expect(formatMoney(money('CLP', -500n), { sign: true })).toBe('−$500')
    expect(formatMoney(money('CLP', 0n), { sign: true })).toBe('$0')
  })
  it('una fecha civil no cambia de día', () => {
    expect(formatDay('2026-12-01')).toBe('1 de diciembre')
  })
})
