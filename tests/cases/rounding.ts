/**
 * Casos dorados de la regla de redondeo aprobada: mitad lejos de cero y reparto por mayor residuo.
 * Los importes son unidades menores; las fracciones se escriben como numerador y denominador.
 */
export const ROUNDING: { num: bigint; den: bigint; expected: bigint }[] = [
  { num: 5n, den: 2n, expected: 3n },
  { num: -5n, den: 2n, expected: -3n },
  { num: 1n, den: 2n, expected: 1n },
  { num: -1n, den: 2n, expected: -1n },
  { num: 7n, den: 2n, expected: 4n },
  { num: 249n, den: 100n, expected: 2n },
  { num: -249n, den: 100n, expected: -2n },
  { num: 0n, den: 7n, expected: 0n },
  // Un `number` ya habría perdido la unidad final.
  { num: 18_014_398_509_481_987n, den: 2n, expected: 9_007_199_254_740_994n },
]

export const ALLOCATION: Record<string, { total: bigint; weights: bigint[]; expected: bigint[] }> = {
  '100 en 3 cuotas': { total: 100n, weights: [1n, 1n, 1n], expected: [34n, 33n, 33n] },
  'dos unidades restantes': { total: 101n, weights: [1n, 1n, 1n], expected: [34n, 34n, 33n] },
  'total negativo': { total: -100n, weights: [1n, 1n, 1n], expected: [-34n, -33n, -33n] },
  'menos unidades que partes': { total: 2n, weights: [1n, 1n, 1n], expected: [1n, 1n, 0n] },
  'el mayor residuo gana al orden': { total: 10n, weights: [1n, 2n, 4n], expected: [1n, 3n, 6n] },
  'peso cero': { total: 5n, weights: [0n, 1n, 1n], expected: [0n, 3n, 2n] },
  'total cero': { total: 0n, weights: [1n, 2n], expected: [0n, 0n] },
  'sobre el entero seguro': {
    total: 9_007_199_254_740_993n,
    weights: [1n, 1n],
    expected: [4_503_599_627_370_497n, 4_503_599_627_370_496n],
  },
}
