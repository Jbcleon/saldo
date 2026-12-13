import type { ErrorCode, Posting, RecordOperation } from '@/contracts'
import { money } from '@/contracts'
import { account, carrying, clp, foreign, system } from './journal'
import { entryId, quote, refund as refundOperation, single, transfer } from './operations'

/**
 * `reverse` apunta a un paso anterior por su posición en la lista. Las devoluciones se refieren al primer paso, cuyo
 * identificador sintético es `entryId(1)`.
 */
export type Step = { record: RecordOperation } | { reverse: number }

/**
 * Casos dorados de reversión. Las cuentas parten vacías; se registran los pasos en orden, todos válidos, y luego se
 * revierte `target`: el resultado son las partidas esperadas o el código de error.
 */
export type ReversalCase = { steps: Step[]; target: number; expected: Posting[] | ErrorCode }

const buy = (usd: bigint, rate: string, book: bigint): Step => ({
  record: transfer('own_transfer', ['bank', book], ['dollars', usd], [quote('USD', rate)]),
})
const sell = (usd: bigint, rate: string, book: bigint): Step => ({
  record: transfer('own_transfer', ['dollars', usd], ['bank', book], [quote('USD', rate)]),
})
const unbuy = (usd: bigint, rate: string, book: bigint) => [
  clp(account('bank'), book),
  foreign(account('dollars'), 'USD', -usd, rate, -book),
]

// Dos compras de 100 USD, a 900 y a 1.000. El costo promedio es 950.
const purchases = [buy(10_000n, '900', 90_000n), buy(10_000n, '1000', 100_000n)]
const purchase: Step = { record: single('expense', 'bank', 1_000n) }
const refund: Step = { record: refundOperation('bank', 400n, entryId(1)) }
// Dos cargos de 1 UF, a 39.000 y a 41.000, y el pago de una al costo promedio.
const debts: Step[] = ['39000', '41000'].map((rate) => ({
  record: single('expense', 'mortgage', 10_000n, [quote('CLF', rate)]),
}))
const payment: Step = {
  record: transfer('debt_payment', ['bank', 40_000n], ['mortgage', 10_000n], [quote('CLF', '40000')]),
}

export const REVERSALS: Record<string, ReversalCase> = {
  'sin movimientos posteriores es el inverso exacto': {
    steps: purchases,
    target: 1,
    expected: unbuy(10_000n, '1000', 100_000n),
  },
  // La venta usó 95.000 de costo; sin la compra a 900, el costo real era 100.000.
  'saldo cero con costo residual: se cierra como pérdida': {
    steps: [...purchases, sell(10_000n, '950', 95_000n)],
    target: 0,
    expected: [
      ...unbuy(10_000n, '900', 90_000n),
      carrying(account('dollars'), 'USD', -5_000n),
      clp(system('fx_loss'), 5_000n),
    ],
  },
  // Sin la compra a 1.000, el costo real era 90.000.
  'saldo cero con costo negativo: se cierra como ganancia': {
    steps: [...purchases, sell(10_000n, '950', 95_000n)],
    target: 1,
    expected: [
      ...unbuy(10_000n, '1000', 100_000n),
      carrying(account('dollars'), 'USD', 5_000n),
      clp(system('fx_gain'), -5_000n),
    ],
  },
  'tras una venta parcial queda saldo y no se cierra nada': {
    steps: [...purchases, sell(5_000n, '950', 47_500n)],
    target: 0,
    expected: unbuy(10_000n, '900', 90_000n),
  },
  // Quedarían 10 USD con un costo de −40.445.
  'costo de signo contrario al saldo': {
    steps: [buy(10_000n, '900', 90_000n), buy(10_000n, '1', 100n), sell(9_000n, '450.5', 40_545n)],
    target: 0,
    expected: 'not_reversible',
  },
  'gasto con una devolución vigente': { steps: [purchase, refund], target: 0, expected: 'not_reversible' },
  'gasto cuya devolución ya se revirtió': {
    steps: [purchase, refund, { reverse: 1 }],
    target: 0,
    expected: [clp(account('bank'), 1_000n), clp(system('expense'), -1_000n)],
  },
  // Se pagaron 40.000 por la deuda que queda, de 41.000. Es reajuste de UF, no cambio de moneda.
  'deuda en UF saldada con costo residual: se cierra como reajuste': {
    steps: [...debts, payment],
    target: 0,
    expected: [
      foreign(account('mortgage'), 'CLF', 10_000n, '39000', 39_000n),
      clp(system('expense'), -39_000n),
      carrying(account('mortgage'), 'CLF', 1_000n),
      clp(system('uf_gain'), -1_000n),
    ],
  },
  'un pago en UF con redondeo se revierte completo': {
    steps: [
      { record: single('expense', 'mortgage', 256_407n, [quote('CLF', '39000')]) },
      { record: transfer('debt_payment', ['bank', 1_000_000n], ['mortgage', 256_407n], [quote('CLF', '39000.55')]) },
    ],
    target: 1,
    expected: [
      clp(account('bank'), 1_000_000n),
      foreign(account('mortgage'), 'CLF', -256_407n, '39000.55', -1_000_001n),
      // 25,6407 UF × 39.000 = 999.987,3: el reajuste es de 14 pesos y el redondeo, de 1.
      carrying(account('mortgage'), 'CLF', 14n),
      clp(system('uf_loss'), -14n),
      clp(system('rounding_gain'), 1n),
    ],
  },
  'el gasto de una compra devuelta en otra moneda no se revierte': {
    steps: [
      { record: single('expense', 'dollars', 10_000n, [quote('USD', '900')]) },
      { record: refundOperation('bank', 100_000n, entryId(1), [], money('USD', 10_000n)) },
    ],
    target: 0,
    expected: 'not_reversible',
  },
  'la devolución en otra moneda revierte su diferencia de cambio': {
    steps: [
      { record: single('expense', 'dollars', 10_000n, [quote('USD', '900')]) },
      { record: refundOperation('bank', 100_000n, entryId(1), [], money('USD', 10_000n)) },
    ],
    target: 1,
    expected: [clp(account('bank'), -100_000n), clp(system('expense'), 90_000n), clp(system('fx_gain'), 10_000n)],
  },
  'el saldo resultante no cabe en el rango': {
    steps: [
      { record: single('expense', 'bank', 1n) },
      { record: single('income', 'bank', 2n ** 63n - 1n) },
      { record: single('income', 'bank', 1n) },
    ],
    target: 0,
    expected: 'out_of_range',
  },
  'reversión repetida': { steps: [purchase, { reverse: 0 }], target: 0, expected: 'already_reversed' },
  'reversión de una reversión': { steps: [purchase, { reverse: 0 }], target: 1, expected: 'not_reversible' },
}
