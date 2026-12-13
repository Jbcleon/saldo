import { type Commitments, fail, HORIZONS, type Horizon, type Result } from '@/contracts'
import { commitmentsOf } from '@/domain/credit'
import { dayOf, monthsAfter } from '@/domain/credit/calendar'
import { readCards } from './cards'
import { type Clock, civilDate } from './dates'
import type { CardStore, LedgerReader } from './ports'

/** Compromisos conocidos hasta dentro de `horizon` meses. Los vencidos siempre se incluyen. */
export async function readCommitments(
  horizon: Horizon,
  { reader, cards }: { reader: Pick<LedgerReader, 'accounts'>; cards: Pick<CardStore, 'basis'> },
  now: Clock = () => new Date(),
): Promise<Result<Commitments>> {
  if (!HORIZONS.includes(horizon)) return fail('invalid_input', 'horizon')
  // Primero las tarjetas: una cuenta nunca se borra, así que todas aparecen en la segunda lectura.
  const summaries = await readCards(null, { cards })
  if (!summaries.ok) return summaries
  const accounts = await reader.accounts()
  if (!accounts.ok) return accounts
  const today = civilDate(now())
  return commitmentsOf(summaries.value, accounts.value, { today, until: monthsAfter(today, horizon, dayOf(today)) })
}
