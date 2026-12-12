import { type ErrorCode, fail, ok, type Result } from '@/contracts'

/** Error de regla con código estable. Es interno: las funciones públicas devuelven `Result`. */
export class Fault extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
  ) {
    super(detail === undefined ? code : `${code}: ${detail}`)
  }
}

/** Convierte un `Fault` en `Result`. Cualquier otro error es un defecto y se propaga. */
export function attempt<T>(run: () => T): Result<T> {
  try {
    return ok(run())
  } catch (error) {
    if (error instanceof Fault) return fail(error.code, error.detail)
    throw error
  }
}
