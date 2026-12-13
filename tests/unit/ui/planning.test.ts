import { describe, expect, it } from 'vitest'
import { barsOf } from '../../../src/components/planning/bars'
import { type MeasuredMoney, money } from '../../../src/contracts'

const clp = (minor: bigint): MeasuredMoney => ({ state: 'known', value: money('CLP', minor) })

describe('barras de planificación y evolución', () => {
  it('son proporcionales al mayor valor', () => {
    expect(barsOf([clp(100n), clp(50n), clp(0n)])).toEqual([100, 50, 0])
  })

  it('no dibujan lo desconocido, lo negativo ni otra unidad', () => {
    const unknown: MeasuredMoney = { state: 'unknown', reasons: ['not_tracked'] }
    const usd: MeasuredMoney = { state: 'known', value: money('USD', 10n) }
    expect(barsOf([clp(10n), unknown, clp(-5n), usd])).toEqual([100, null, null, null])
    expect(barsOf([clp(0n)])).toEqual([null])
  })
})
