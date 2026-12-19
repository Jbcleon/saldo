import { randomBytes, randomUUID } from 'node:crypto'
import { runtimeOf } from '../../src/infrastructure/runtime.ts'

// Prueba negativa del proveedor real: no confundir el cierre de la interfaz con el cierre de Auth.
try {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private') throw new Error('Private target required')
  const settings = await fetch(`${runtime.supabaseUrl}/auth/v1/settings`, {
    headers: { apikey: runtime.publishableKey },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  if (!settings.ok || (await settings.json()).disable_signup !== true)
    throw new Error('Registration closure not configured')
  const response = await fetch(`${runtime.supabaseUrl}/auth/v1/signup`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { apikey: runtime.publishableKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `saldo-registration-probe-${randomUUID()}@example.com`,
      password: randomBytes(32).toString('base64url'),
    }),
  })
  const data = await response.json()
  if (![400, 403, 422].includes(response.status) || (data.error_code ?? data.code) !== 'signup_disabled')
    throw new Error('Registration not demonstrably disabled')
  console.log('Registro público rechazado directamente por Supabase Auth.')
} catch {
  console.error(
    'No se acreditó el cierre del registro público. No activar producción; revisar configuración y la identidad sintética de comprobación.',
  )
  process.exitCode = 1
}
