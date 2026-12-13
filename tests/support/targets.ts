import { requireLoopback } from '@/infrastructure/runtime'

/**
 * Las pruebas solo escriben en destinos locales. Se valida cada destino antes de conectarse;
 * una URL ausente o remota detiene la suite en vez de omitirla.
 */
export function requireLocalTarget(name: string, protocols: string[]): string {
  const value = process.env[name]
  if (!value) throw new Error(`Falta ${name}`)
  return requireLoopback(name, value, protocols)
}
