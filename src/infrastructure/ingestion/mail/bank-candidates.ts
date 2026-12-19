import { foldText } from '@/domain/ingestion/text'
import { addressOf } from './headers'
import { PUBLIC_BANK_NOTIFICATION_SENDERS } from './public-senders'

/** Observaciones del propietario: seleccionan candidatos, nunca autentican ni interpretan importes. */
const OBSERVED: Readonly<Record<string, readonly string[]>> = {
  [PUBLIC_BANK_NOTIFICATION_SENDERS[0]]: [
    'cargo en cuenta',
    'compra con tarjeta de credito',
    'cartola cuenta corriente',
  ],
  [PUBLIC_BANK_NOTIFICATION_SENDERS[1]]: ['transferencia entre mis cuentas', 'transferencia a terceros'],
}
export function bankMailCandidate(from: string, subject: string): 'notice' | 'statement' | 'unrecognized' | null {
  const subjects = OBSERVED[addressOf(from)]
  if (!subjects) return null
  const normalized = foldText(subject).replace(/[.\s]+$/g, '')
  if (!subjects.includes(normalized)) return 'unrecognized'
  return normalized === 'cartola cuenta corriente' ? 'statement' : 'notice'
}
