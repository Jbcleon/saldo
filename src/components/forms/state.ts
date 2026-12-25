import type { ErrorCode } from '@/contracts'

export type FormState =
  | { status: 'idle' }
  | { status: 'done'; message: string; href?: string; linkLabel?: string }
  | { status: 'error'; message: string; href?: string; linkLabel?: string }
  /** No hubo respuesta fiable: puede haberse guardado o no. Reintentar usa la misma clave y no duplica. */
  | { status: 'unknown'; message: string }

export const IDLE: FormState = { status: 'idle' }

export const ERROR_MESSAGE: Record<ErrorCode, string> = {
  invalid_input: 'Revisa los datos del formulario.',
  out_of_range: 'El importe o el saldo resultante es demasiado grande.',
  unbalanced: 'El asiento no cuadra, así que no se guardó.',
  unit_mismatch: 'La moneda del importe no coincide con la de la cuenta.',
  fx_quote_missing: 'Falta un tipo de cambio para esa fecha.',
  fx_mismatch: 'El tipo de cambio no corresponde a esta operación.',
  review_required: 'Falta evidencia para confirmarlo. No se escribió nada en tus saldos.',
  split_mismatch: 'La división debe sumar exactamente el importe del movimiento.',
  not_found: 'No encontramos ese registro.',
  account_closed: 'La cuenta está cerrada.',
  account_in_use:
    'Esta cuenta tiene movimientos, un saldo de corte o vínculos. Puedes conservar su historial al cerrarla.',
  balance_not_zero: 'Solo se puede cerrar una cuenta con saldo cero. Transfiere o paga el saldo primero.',
  balance_unknown: 'Primero registra el saldo inicial: sin él no se sabe si queda saldo.',
  already_opened: 'La cuenta ya tiene un saldo inicial.',
  already_resolved: 'Esta revisión ya se resolvió.',
  duplicated_name: 'Ya existe una categoría con ese nombre en el mismo nivel.',
  idempotency_conflict: 'Ya se guardó otro contenido con este formulario. Recarga la página y revisa tus movimientos.',
  stale_position: 'El saldo cambió mientras guardabas. No se escribió nada: vuelve a intentarlo.',
  sync_in_progress: 'Ya hay una sincronización en curso. Espera a que termine.',
  format_unrecognized: 'No reconocemos el formato de este documento, así que no se importó nada.',
  document_unreadable: 'No se pudo leer el archivo. Puede estar dañado, protegido o ser demasiado grande.',
  already_reversed: 'Este movimiento ya está revertido.',
  not_reversible: 'Este movimiento no se puede revertir en su estado actual.',
  unauthenticated: 'La sesión no es válida.',
  unavailable: 'El servicio de datos no está disponible.',
}
