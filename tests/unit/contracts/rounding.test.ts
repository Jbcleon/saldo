import { describe, expect, it } from 'vitest'
import { ALLOCATION, ROUNDING } from '../../cases/rounding'

// Comprueba los casos contra la definición de la regla. El motor los usa después contra su implementación.
const abs = (n: bigint) => (n < 0n ? -n : n)

describe('casos de redondeo', () => {
  it.each(ROUNDING)('$num / $den → $expected', ({ num, den, expected }) => {
    const distance = 2n * abs(expected * den - num)
    expect(distance <= den).toBe(true)
    if (distance === den) expect(abs(expected * den) > abs(num)).toBe(true)
  })
})

describe('casos de reparto', () => {
  it.each(Object.entries(ALLOCATION))('%s: conserva el total y asigna bien los residuos', (_, c) => {
    const weight = c.weights.reduce((a, b) => a + b, 0n)
    expect(c.expected.reduce((a, b) => a + b, 0n)).toBe(c.total)
    const parts = c.weights.map((w, i) => {
      const exact = abs(c.total) * w
      const extra = abs(c.expected[i] ?? 0n) - exact / weight
      return { remainder: exact % weight, extra }
    })
    for (const { extra } of parts) expect(extra === 0n || extra === 1n).toBe(true)
    for (const [i, a] of parts.entries()) {
      for (const [j, b] of parts.entries()) {
        if (a.extra > b.extra) {
          expect(a.remainder > b.remainder || (a.remainder === b.remainder && i < j)).toBe(true)
        }
      }
    }
  })
})
