import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { OutlookAuthorizationError } from './authorization'

const Claims = z.object({
  sub: z.string().uuid(),
  session_id: z.string().uuid(),
  aal: z.literal('aal2'),
  exp: z.number().int(),
})
export type VerifiedMailSession = {
  readonly subject: string
  readonly session: string
  readonly aal: 'aal2'
  readonly expiresAt: number
}

/** Nunca acepta claims decodificados de una cookie: Auth verifica firma y usuario en el servidor. */
export async function verifiedMailSession(client: SupabaseClient, now = Date.now()): Promise<VerifiedMailSession> {
  const identity = await client.auth.getUser()
  if (identity.error || !identity.data.user?.email_confirmed_at) throw new OutlookAuthorizationError('reauthorization')
  const verified = await client.auth.getClaims()
  const parsed = Claims.safeParse(verified.data?.claims)
  if (verified.error || !parsed.success || parsed.data.sub !== identity.data.user.id || parsed.data.exp * 1000 <= now)
    throw new OutlookAuthorizationError('reauthorization')
  return { subject: parsed.data.sub, session: parsed.data.session_id, aal: 'aal2', expiresAt: parsed.data.exp }
}
