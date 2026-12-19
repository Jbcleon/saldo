import { z } from 'zod'

export const AccessEmail = z.string().trim().email().max(254)
export const EmailCode = z.string().regex(/^\d{6,10}$/)
export const EmailPurpose = z.enum(['invite', 'recovery', 'signup'])
export const NewPassword = z.string().min(15).max(128)

/** La fecha procede de getUser(), nunca del formulario ni de un JWT sin verificar. */
export function recentAuthentication(lastSignIn: string | undefined, now: Date): boolean {
  if (!lastSignIn) return false
  const age = now.getTime() - Date.parse(lastSignIn)
  return Number.isFinite(age) && age >= 0 && age <= 10 * 60 * 1000
}
