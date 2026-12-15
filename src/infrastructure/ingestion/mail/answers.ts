import { fail, type Result } from '@/contracts'

/** Una respuesta HTTP de un proveedor, ya leída. Así el adaptador no depende de cómo se hizo la llamada. */
export type Answer<T> =
  { readonly status: 200; readonly body: T } | { readonly status: number; readonly body?: unknown }

/** El puerto entrega un cuerpo ya decodificado solo para respuestas correctas. */
export const succeeded = <T>(answer: Answer<T>): answer is { readonly status: 200; readonly body: T } =>
  answer.status === 200 && answer.body !== undefined

/** Un permiso retirado se distingue de una caída: el primero pide volver a autorizar. */
export const failureOf = (status: number): Result<never> =>
  fail(status === 401 || status === 403 ? 'unauthenticated' : 'unavailable', 'mail')

/** El instante de un texto o un número de milisegundos, o `null` si no es uno válido. */
export function instantOf(value: string | number): string | null {
  const time = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(time) && time > 0 && time <= 8_640_000_000_000_000 ? new Date(time).toISOString() : null
}
