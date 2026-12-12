import type { JournalEntry, Posting, Result, ReverseEntryRequest } from '@/contracts'
import { attempt, Fault } from '../fault'
import { negate } from '../money/money'

/** Contenido del asiento que revierte a otro. Los identificadores y la hora los asigna la base. */
export type Reversal = Omit<JournalEntry, 'id' | 'recordedAt' | 'reversedBy'>

const opposite = (posting: Posting): Posting => ({
  ...posting,
  amount: negate(posting.amount),
  bookAmount: negate(posting.bookAmount),
})

/**
 * Inverso exacto: conserva cantidades, tasas y ajustes de costo originales, sin volver a valorizar. Una reversión no
 * se revierte; el hecho se registra de nuevo.
 */
export const buildReversal = (
  entry: JournalEntry,
  { reversedOn, reason }: Pick<ReverseEntryRequest, 'reversedOn' | 'reason'>,
): Result<Reversal> =>
  attempt(() => {
    if (entry.kind === 'reversal') throw new Fault('not_reversible')
    if (entry.reversedBy !== null) throw new Fault('already_reversed')
    return {
      kind: 'reversal',
      occurredOn: reversedOn,
      postedOn: reversedOn,
      description: reason,
      bookUnit: entry.bookUnit,
      postings: entry.postings.map(opposite),
      relatedEntryId: null,
      reverses: entry.id,
    }
  })
