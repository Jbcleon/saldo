/**
 * Las pruebas solo escriben en destinos locales. Se valida cada destino antes de conectarse;
 * una URL ausente o remota detiene la suite en vez de omitirla.
 */
export function requireLocalTarget(name: string, protocols: string[]): string {
  const value = process.env[name]
  if (!value) throw new Error(`Falta ${name}`)
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  // `host` en la consulta redirige la conexión de PostgreSQL sin cambiar el hostname visible.
  if (!local || !protocols.includes(url.protocol) || url.searchParams.has('host')) {
    throw new Error(`${name} debe apuntar a un destino local`)
  }
  return value
}
