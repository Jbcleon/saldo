import { type CookieMethodsServer, createServerClient } from '@supabase/ssr'
import type { PrivateRuntime } from '../runtime'

/** Solo servidor. Sin cliente de navegador, localStorage ni claves que omitan RLS. Uno por solicitud. */
export function createPrivateClient(runtime: PrivateRuntime, cookies: CookieMethodsServer) {
  return createServerClient(runtime.supabaseUrl, runtime.publishableKey, {
    cookieOptions: { name: '__Host-saldo-session', httpOnly: true, secure: true, sameSite: 'lax', path: '/' },
    cookies,
  })
}

export const PRIVATE_CACHE_CONTROL = 'private, no-cache, no-store, must-revalidate, max-age=0'
