import { Fault } from '../fault'

export const abs = (n: bigint) => (n < 0n ? -n : n)

/** `num / den` redondeado al entero más cercano, con la mitad lejos de cero: −2,5 → −3. */
export function divideRounded(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new Fault('invalid_input', 'denominator')
  const magnitude = (2n * abs(num) + den) / (2n * den)
  return num < 0n ? -magnitude : magnitude
}

/**
 * Reparte `total` según `weights` sin perder unidades. Cada parte recibe su cociente truncado hacia cero y las
 * unidades restantes van de a una a los mayores residuos; en un empate, a las primeras partes.
 */
export function allocate(total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((a, b) => a + b, 0n)
  if (sum <= 0n || weights.some((weight) => weight < 0n)) throw new Fault('invalid_input', 'weights')

  const magnitude = abs(total)
  const parts = weights.map((weight, index) => {
    const exact = magnitude * weight
    return { index, units: exact / sum, remainder: exact % sum }
  })
  let left = magnitude - parts.reduce((a, part) => a + part.units, 0n)
  // `sort` es estable: los empates conservan el orden original.
  for (const part of [...parts].sort((a, b) =>
    a.remainder === b.remainder ? 0 : a.remainder > b.remainder ? -1 : 1,
  )) {
    if (left === 0n) break
    part.units += 1n
    left -= 1n
  }
  return parts.map(({ units }) => (total < 0n ? -units : units))
}
