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

export type PrivateRuntime = {
  readonly mode: 'private'
  readonly supabaseUrl: string
  readonly publishableKey: string
  readonly appOrigin: string
}

export type Runtime =
  { readonly mode: 'demo' } | { readonly mode: 'local'; readonly databaseUrl: string } | PrivateRuntime

/** El servidor solo recibe una clave publicable: nunca service_role ni una clave secreta. */
function privateRuntime(env: Readonly<Record<string, string | undefined>>): PrivateRuntime {
  const supabaseUrl = env.SALDO_SUPABASE_URL ?? ''
  const publishableKey = env.SALDO_SUPABASE_PUBLISHABLE_KEY ?? ''
  const appOrigin = env.SALDO_APP_ORIGIN ?? ''
  const backend = URL.canParse(supabaseUrl) ? new URL(supabaseUrl) : null
  const origin = URL.canParse(appOrigin) ? new URL(appOrigin) : null
  if (
    backend === null ||
    backend.protocol !== 'https:' ||
    !/^[a-z0-9]+\.supabase\.co$/.test(backend.hostname) ||
    backend.origin !== supabaseUrl ||
    !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) ||
    origin === null ||
    origin.protocol !== 'https:' ||
    origin.origin !== appOrigin ||
    origin.username !== '' ||
    origin.password !== ''
  )
    throw new Error('Configuración incompleta o inválida del espacio privado')
  return { mode: 'private', supabaseUrl, publishableKey, appOrigin }
}

/**
 * De dónde salen los datos. `demo` son ejemplos fijos y de solo lectura; `local` es la base de desarrollo, con una
 * identidad fija y sin inicio de sesión, y por eso solo acepta un destino en este equipo. Un valor desconocido falla: no se
 * muestra la demostración en lugar de lo que se pidió.
 */
export function runtimeOf(env: Readonly<Record<string, string | undefined>>): Runtime {
  const mode = env.SALDO_DATA_MODE || 'demo'
  if (mode === 'demo') return { mode }
  if (mode === 'private') return privateRuntime(env)
  if (mode !== 'local') throw new Error('SALDO_DATA_MODE debe ser demo, local o private')
  const databaseUrl = env.SALDO_DATABASE_URL || LOCAL_DATABASE_URL
  return { mode, databaseUrl: requireLoopback('SALDO_DATABASE_URL', databaseUrl, ['postgresql:', 'postgres:']) }
}
