import { describe, expect, it } from 'vitest'
import { shares } from '@/components/overview/available'
import { flowWidths } from '@/components/overview/month-flow'
import { parseTheme } from '@/components/shell/theme'
import { type MeasuredMoney, money, type UnitCode } from '@/contracts'

const known = (value: bigint, unit: UnitCode = 'CLP'): MeasuredMoney => ({ state: 'known', value: money(unit, value) })
const unknown: MeasuredMoney = { state: 'unknown', reasons: ['not_tracked'] }

describe('representación de datos financieros', () => {
  it('escala importes superiores a 2^53 sin convertirlos a number', () => {
    expect(flowWidths(known(90_071_992_547_409_930n), known(45_035_996_273_704_965n))).toEqual([100, 50])
  })
  it('no dibuja comparaciones sin datos, con monedas incompatibles o con valores negativos', () => {
    expect(flowWidths(unknown, known(1n))).toBeNull()
    expect(flowWidths(known(1n, 'USD'), known(1n))).toBeNull()
    expect(flowWidths(known(1n), known(-1n))).toBeNull()
    expect(flowWidths(known(0n), known(0n))).toEqual([0, 0])
  })
  it('no presenta un desglose como completo cuando las partes no suman el total', () => {
    expect(shares({ liquid: known(100n), free: known(50n), reserved: known(30n), committed: known(20n) })).toEqual([
      500, 300, 200,
    ])
    expect(shares({ liquid: known(100n), free: known(50n), reserved: known(30n), committed: known(10n) })).toBeNull()
    expect(shares({ liquid: known(100n), free: unknown, reserved: known(30n), committed: known(20n) })).toBeNull()
  })
  it('inicia en claro y conserva la preferencia explícita de seguir el sistema', () => {
    expect(parseTheme(undefined)).toBe('light')
    expect(parseTheme('invalid')).toBe('light')
    expect(parseTheme('system')).toBe('system')
    expect(parseTheme('dark')).toBe('dark')
  })
})
