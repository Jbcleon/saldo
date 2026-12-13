import {
  type EntryDetail,
  fail,
  type Money,
  type PostedEntry,
  type Result,
  type ReverseEntryRequest,
  ReverseEntryRequestSchema,
} from '@/contracts'
import { movementOf } from '@/domain/ledger'
import { minorOf, moneyOf } from '@/domain/money'
import { type Clock, rejectFuture } from './dates'
import type { LedgerReader, LedgerWriter } from './ports'

/** Corrige un asiento con otro que lo revierte. Las partidas las calcula la base con los saldos vigentes. */
export async function reverseEntry(
  command: ReverseEntryRequest,
  { reader, ledger }: { reader: Pick<LedgerReader, 'entry'>; ledger: Pick<LedgerWriter, 'reverse'> },
  now: Clock = () => new Date(),
): Promise<Result<PostedEntry>> {
  const parsed = ReverseEntryRequestSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  const future = rejectFuture([parsed.data.reversedOn], now)
  if (future !== null) return future
  const original = await reader.entry(parsed.data.entryId)
  if (!original.ok) return original
  if (parsed.data.reversedOn < original.value.occurredOn) return fail('invalid_input', 'before_entry')
  return ledger.reverse(parsed.data)
}

/** Lo que se puede hacer con un asiento, para que la interfaz no lo deduzca ni calcule importes. */
export type EntryOptions = {
  /** Importe que deben sumar las divisiones, o `null` si el asiento no se clasifica. */
  readonly classifiable: Money | null
  /** Parte del gasto que todavía se puede devolver, en su unidad original, o `null` si no admite devoluciones. */
  readonly refundable: Money | null
  /** La base puede rechazarla igualmente, por ejemplo si una cuenta se cerró. */
  readonly reversible: boolean
}

export function entryOptions({ entry, refunded }: EntryDetail): EntryOptions {
  const active = entry.reversedBy === null && entry.kind !== 'reversal'
  const hasRefunds = refunded !== null && (minorOf(refunded.amount) !== 0n || minorOf(refunded.otherBook) !== 0n)
  const reversible = active && !hasRefunds
  if (entry.kind !== 'expense' && entry.kind !== 'income' && entry.kind !== 'refund') {
    return { classifiable: null, refundable: null, reversible }
  }
  const { amount } = movementOf(entry)
  if (!active || entry.kind !== 'expense' || refunded === null) {
    return { classifiable: amount, refundable: null, reversible }
  }
  const left = minorOf(amount) - minorOf(refunded.amount)
  // Una devolución registrada con el contrato anterior exige reconstruir la asignación antes de admitir otra.
  const refundable = left > 0n && minorOf(refunded.otherBook) === 0n ? moneyOf(amount.unit, left) : null
  return { classifiable: amount, refundable, reversible }
}
