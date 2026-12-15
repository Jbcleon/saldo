import type { MovementNature } from '@/contracts'
import { foldText } from '@/domain/ingestion/text'

/** Cómo describe el banco cada tipo de movimiento de una cuenta. Solo orienta la propuesta. */
const WORDING: readonly (readonly [RegExp, MovementNature])[] = [
  [/^(traspaso|transferencia)\b/, 'transfer'],
  [/^pago\b.*\b(tarjeta|t\.? ?c\.?)( |$)/, 'card_payment'],
  [/^pago\b.*\b(credito|prestamo|hipotecario|dividendo)\b/, 'loan_payment'],
  [/^giro\b/, 'withdrawal'],
  [/^comision\b/, 'fee'],
  [/^(impuesto|iva)\b/, 'tax'],
  [/^interes(es)?\b/, 'interest'],
  [/^(devolucion|reversa|anulacion)\b/, 'refund'],
  [/^(compra|pago)\b/, 'purchase'],
  [/^(abono|deposito|remuneracion)\b/, 'deposit'],
]

export const accountNature = (description: string): MovementNature =>
  WORDING.find(([pattern]) => pattern.test(foldText(description)))?.[1] ?? 'other'

export const BANK = /\bbanco de chile\b/
