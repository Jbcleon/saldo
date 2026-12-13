import type { AccountId, JournalEntry, Posting, Result, ReverseEntryRequest } from '@/contracts'
import { attempt, Fault } from '../fault'
import { minorOf, moneyOf, negate } from '../money/money'
import { type AccountState, addPosting, assertPosition, EMPTY } from './position'

/** Contenido del asiento que revierte a otro. Los identificadores y la hora los asigna la base. */
export type Reversal = Omit<JournalEntry, 'id' | 'recordedAt' | 'reversedBy'>

export type ReversalContext = {
  /** Estado vigente de las cuentas del asiento. */
  readonly accounts: ReadonlyMap<AccountId, AccountState>
  readonly hasActiveRefunds: boolean
}

const opposite = (posting: Posting): Posting => ({
  ...posting,
  amount: negate(posting.amount),
  bookAmount: negate(posting.bookAmount),
})

/**
 * Cierra el costo que queda en una cuenta sin saldo. Aparece al revertir una entrada cuando parte de su costo ya salió en
 * otra operación: lo que falta o sobra corrige la diferencia realizada entonces.
 */
function closeResidualCosts(entry: JournalEntry, postings: readonly Posting[], accounts: ReversalContext['accounts']) {
  const adjustments: Posting[] = []
  const differences: Posting[] = []
  const ids = new Set(postings.flatMap(({ account }) => (account.kind === 'account' ? [account.id] : [])))
  for (const id of ids) {
    const state = accounts.get(id)
    if (state === undefined) throw new Fault('not_found')
    if (state.status === 'closed') throw new Fault('account_closed')
    const recorded = postings
      .filter((p) => p.account.kind === 'account' && p.account.id === id)
      .reduce(addPosting, state.recorded ?? state.position ?? EMPTY)
    assertPosition(recorded, state.unit, entry.bookUnit, false)
    if (state.unit === entry.bookUnit || state.position === null) continue

    const { quantity, cost } = postings
      .filter(({ account }) => account.kind === 'account' && account.id === id)
      .reduce(addPosting, state.position)
    if (cost === 0n) continue
    if (quantity === 0n) {
      const residual = moneyOf(entry.bookUnit, cost)
      const role = state.unit === 'CLF' ? (cost > 0n ? 'uf_loss' : 'uf_gain') : cost > 0n ? 'fx_loss' : 'fx_gain'
      const zero = moneyOf(state.unit, 0n)
      adjustments.push({ account: { kind: 'account', id }, amount: zero, bookAmount: negate(residual), fx: null })
      differences.push({ account: { kind: 'system', role }, amount: residual, bookAmount: residual, fx: null })
    } else if (quantity > 0n !== cost > 0n) {
      throw new Fault('not_reversible', 'cost_sign')
    }
  }
  return [...adjustments, ...differences]
}

/**
 * Inverso exacto: conserva cantidades, tasas y ajustes originales, sin volver a valorizar. Solo agrega el cierre del costo
 * residual. Una reversión no se revierte; el hecho se registra de nuevo.
 */
export const buildReversal = (
  entry: JournalEntry,
  { reversedOn, reason }: Pick<ReverseEntryRequest, 'reversedOn' | 'reason'>,
  { accounts, hasActiveRefunds }: ReversalContext,
): Result<Reversal> =>
  attempt(() => {
    if (entry.reversedBy !== null) throw new Fault('already_reversed')
    if (entry.kind === 'reversal') throw new Fault('not_reversible', 'reversal')
    if (hasActiveRefunds) throw new Fault('not_reversible', 'active_refunds')
    const inverse = entry.postings.map(opposite)
    const postings = [...inverse, ...closeResidualCosts(entry, inverse, accounts)]
    if (postings.reduce((sum, posting) => sum + minorOf(posting.bookAmount), 0n) !== 0n) throw new Fault('unbalanced')
    return {
      kind: 'reversal',
      occurredOn: reversedOn,
      postedOn: reversedOn,
      description: reason,
      bookUnit: entry.bookUnit,
      postings,
      relatedEntryId: null,
      reverses: entry.id,
      unmeasuredFx: entry.unmeasuredFx ?? [
        ...new Set(
          entry.postings.flatMap((p) =>
            p.account.kind === 'account' && p.amount.unit !== entry.bookUnit && p.amount.unit !== 'CLF'
              ? [p.account.id]
              : [],
          ),
        ),
      ],
      unmeasuredUf: entry.unmeasuredUf ?? [
        ...new Set(
          entry.postings.flatMap((p) =>
            p.account.kind === 'account' && p.amount.unit !== entry.bookUnit && p.amount.unit === 'CLF'
              ? [p.account.id]
              : [],
          ),
        ),
      ],
    }
  })
