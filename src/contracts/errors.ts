import { z } from 'zod'

/** Códigos estables entre SQL, aplicación e interfaz. Las RPC los devuelven como `message` de la excepción. */
export const ERROR_CODES = [
  'invalid_input',
  'out_of_range',
  'unbalanced',
  'unit_mismatch',
  'fx_quote_missing',
  'fx_mismatch',
  /** Falta evidencia para confirmar; el caso de uso debe crear un elemento de revisión sin escribir el ledger. */
  'review_required',
  /** La división de un movimiento no suma exactamente su importe. */
  'split_mismatch',
  /** También cuando la cuenta o el asiento existe pero es de otro propietario. */
  'not_found',
  'account_closed',
  'account_in_use',
  /** Solo se cierra una cuenta con saldo cero: primero hay que transferirlo, pagarlo o registrar su destino. */
  'balance_not_zero',
  /** Solo se cierra una cuenta con apertura conocida: sin ella no se sabe si queda saldo. */
  'balance_unknown',
  /** La cuenta ya tiene una apertura vigente. Se corrige revirtiéndola y registrando otra. */
  'already_opened',
  /** La revisión ya se confirmó o se descartó de otra forma. */
  'already_resolved',
  /** Ya existe una categoría con ese nombre en el mismo nivel, aunque esté archivada. */
  'duplicated_name',
  /** Misma clave con contenido distinto: nunca se ignora ni se sobrescribe. */
  'idempotency_conflict',
  /** Un saldo usado para calcular el asiento cambió antes de escribirlo: hay que leerlo y calcular de nuevo. */
  'stale_position',
  /** Otra sincronización de la misma conexión sigue en curso. */
  'sync_in_progress',
  /** Ningún adaptador reconoce el documento. No se adivina su estructura. */
  'format_unrecognized',
  /** El archivo no se puede leer: está dañado, protegido, vacío o excede los límites. */
  'document_unreadable',
  'already_reversed',
  'not_reversible',
  'unauthenticated',
  'unavailable',
] as const
export const ErrorCodeSchema = z.enum(ERROR_CODES)
export type ErrorCode = z.infer<typeof ErrorCodeSchema>

export type SaldoError = { readonly code: ErrorCode; readonly detail?: string }
export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: SaldoError }

export const ok = <T>(value: T): Result<T> => ({ ok: true, value })
export const fail = (code: ErrorCode, detail?: string): Result<never> => ({
  ok: false,
  error: detail === undefined ? { code } : { code, detail },
})
