import type { CategoryId, ClassifyEntryRequest, JournalEntry, Money, Result } from '@/contracts'
import { attempt, Fault } from '../fault'
import { minorOf, moneyOf, split } from '../money/money'
import { abs } from '../money/rounding'
import { isCostAdjustment } from './validate'

/**
 * Importe clasificable de un movimiento, como magnitudes: `amount` en su unidad original y `ordinary` es el ingreso o
 * gasto ordinario que registró, sin diferencias de cambio.
 */
export function movementOf(entry: JournalEntry): { amount: Money; ordinary: Money } {
  const { kind, postings, bookUnit } = entry
  if (kind !== 'expense' && kind !== 'income' && kind !== 'refund') throw new Fault('invalid_input', `classify/${kind}`)
  const role = kind === 'income' ? 'income' : 'expense'
  const account = postings.find((p) => p.account.kind === 'account' && !isCostAdjustment(p, bookUnit))
  if (account === undefined) throw new Fault('invalid_input', 'postings')
  const ordinary = postings
    .filter((p) => p.account.kind === 'system' && p.account.role === role)
    .reduce((sum, p) => sum + minorOf(p.bookAmount), 0n)
  return {
    amount: moneyOf(account.amount.unit, abs(minorOf(account.amount))),
    ordinary: moneyOf(bookUnit, abs(ordinary)),
  }
}

export type CategoryShare = { readonly categoryId: CategoryId; readonly amount: Money; readonly book: Money }

/**
 * Comprueba una clasificación y la valoriza. Las divisiones suman exactamente el importe original y sus valores
 * contables suman exactamente el ingreso o gasto. No lee ni produce partidas: el asiento no cambia.
 */
export const classify = (entry: JournalEntry, splits: ClassifyEntryRequest['splits']): Result<CategoryShare[]> =>
  attempt(() => {
    const { amount, ordinary } = movementOf(entry)
    if (splits.length === 0) return []
    if (splits.some((part) => part.amount.unit !== amount.unit)) throw new Fault('unit_mismatch')
    const weights = splits.map((part) => minorOf(part.amount))
    if (weights.some((w) => w <= 0n) || weights.reduce((a, b) => a + b, 0n) !== minorOf(amount)) {
      throw new Fault('split_mismatch')
    }
    const books = split(ordinary, weights)
    return splits.map((part, i) => ({ ...part, book: books[i] ?? moneyOf(entry.bookUnit, 0n) }))
  })
