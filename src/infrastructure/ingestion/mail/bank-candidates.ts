import { foldText } from '@/domain/ingestion/text'
import { addressOf } from './headers'
import { PUBLIC_BANK_NOTIFICATION_SENDERS } from './public-senders'

/** Observaciones del propietario: seleccionan candidatos, nunca autentican ni interpretan importes. */
const OBSERVED: Readonly<Record<string, readonly string[]>> = {
  [PUBLIC_BANK_NOTIFICATION_SENDERS[0]]: [
    'cargo en cuenta',
    'compra con tarjeta de credito',
    'cartola cuenta corriente',
    'giro con tarjeta de debito',
  ],
  [PUBLIC_BANK_NOTIFICATION_SENDERS[1]]: [
    'transferencia entre mis cuentas',
    'transferencia a terceros',
    'aviso de transferencia de fondos',
    'comprobante de retiro deposito',
    'pago de tarjeta de credito nacional',
    'transferencias de fondos a medio de pago fintoc',
    'transferencias de fondos a servipag ltda',
  ],
}
export function bankMailCandidate(from: string, subject: string): 'notice' | 'statement' | 'unrecognized' | null {
  const subjects = OBSERVED[addressOf(from)]
  if (!subjects) return null
  const normalized = foldText(subject).replace(/[.\s]+$/g, '')
  if (!subjects.includes(normalized)) return 'unrecognized'
  return normalized === 'cartola cuenta corriente' ? 'statement' : 'notice'
}
