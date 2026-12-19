import type { SupabaseClient } from '@supabase/supabase-js'

/** Se usa después de getUser(): nunca autoriza a partir de una cookie sin verificar. */
export async function needsSecondFactor(client: SupabaseClient): Promise<boolean> {
  const { data, error } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (error || !data) throw new Error('No fue posible comprobar la seguridad de la sesión')
  return data.currentLevel !== 'aal2' && data.nextLevel === 'aal2'
}
