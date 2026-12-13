// Sin alias ni sintaxis que exija compilar: `scripts/db` importa este archivo directamente con Node.

/** Identidad sintética del modo local. La crea `pnpm db:local` y nunca corresponde a un usuario de Auth. */
export const LOCAL_SUBJECT = 'saldo-local'

/** Base que levanta `pnpm db:local`. El rol es el mismo sin privilegios con el que se conecta la Data API. */
export const LOCAL_DATABASE_URL = 'postgresql://saldo_api@127.0.0.1:55440/saldo_local'

/** Falla si la URL no apunta a este equipo. Nunca incluye el valor en el mensaje: puede traer credenciales. */
export function requireLoopback(name: string, value: string, protocols: readonly string[]): string {
  const url = URL.canParse(value) ? new URL(value) : null
  if (
    url === null ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !protocols.includes(url.protocol) ||
    // `host` en la consulta redirige la conexión de PostgreSQL sin cambiar el hostname visible.
    url.searchParams.has('host')
  ) {
    throw new Error(`${name} debe apuntar a un destino local`)
  }
  return value
}

export type Runtime = { readonly mode: 'demo' } | { readonly mode: 'local'; readonly databaseUrl: string }

/**
 * De dónde salen los datos. `demo` son ejemplos fijos y de solo lectura; `local` es la base de desarrollo, con una
 * identidad fija y sin inicio de sesión, y por eso solo acepta un destino en este equipo. Un valor desconocido falla: no se
 * muestra la demostración en lugar de lo que se pidió.
 */
export function runtimeOf(env: Readonly<Record<string, string | undefined>>): Runtime {
  const mode = env.SALDO_DATA_MODE || 'demo'
  if (mode === 'demo') return { mode }
  if (mode !== 'local') throw new Error('SALDO_DATA_MODE debe ser demo o local')
  const databaseUrl = env.SALDO_DATABASE_URL || LOCAL_DATABASE_URL
  return { mode, databaseUrl: requireLoopback('SALDO_DATABASE_URL', databaseUrl, ['postgresql:', 'postgres:']) }
}
