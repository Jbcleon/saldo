import type { ErrorCode, JournalDraft, Posting } from '@/contracts'
import { account, carrying, clp, draft, foreign, system } from './journal'

/** `refunds` y `reverse` apuntan a un paso anterior por su posición en la lista. */
export type Step = { post: JournalDraft; refunds?: number } | { reverse: number }

/**
 * Casos dorados de reversión. Se registran los pasos en orden, todos válidos, y luego se revierte `target`: el resultado
 * son las partidas esperadas o el código de error.
 */
export type ReversalCase = { steps: Step[]; target: number; expected: Posting[] | ErrorCode }

const buy = (usd: bigint, rate: string, book: bigint): Step => ({
  post: draft('own_transfer', [clp(account('bank'), -book), foreign(account('dollars'), 'USD', usd, rate, book)]),
})
const sell = (usd: bigint, rate: string, book: bigint): Step => ({
  post: draft('own_transfer', [foreign(account('dollars'), 'USD', -usd, rate, -book), clp(account('bank'), book)]),
})
const unbuy = (usd: bigint, rate: string, book: bigint) => [
  clp(account('bank'), book),
  foreign(account('dollars'), 'USD', -usd, rate, -book),
]

// Dos compras de 100 USD, a 900 y a 1.000. El costo promedio es 950.
const purchases = [buy(10_000n, '900', 90_000n), buy(10_000n, '1000', 100_000n)]
const purchase: Step = { post: draft('expense', [clp(account('bank'), -1_000n), clp(system('expense'), 1_000n)]) }
const refund: Step = {
  post: draft('refund', [clp(account('bank'), 400n), clp(system('expense'), -400n)]),
  refunds: 0,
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
  'reversión repetida': { steps: [purchase, { reverse: 0 }], target: 0, expected: 'already_reversed' },
  'reversión de una reversión': { steps: [purchase, { reverse: 0 }], target: 1, expected: 'not_reversible' },
}
