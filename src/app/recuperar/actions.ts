'use server'

import type { FormState } from '@/components/forms/state'
import { AccessEmail } from '@/infrastructure/supabase/account-policy'
import { authActionClient } from '../_auth/action-client'
import { requireAccountLifecycle } from '../_auth/lifecycle'

export async function requestRecovery(_previous: FormState, form: FormData): Promise<FormState> {
  const runtime = requireAccountLifecycle()
  const email = AccessEmail.safeParse(form.get('email'))
  const answer: FormState = {
    status: 'done',
    message:
      'Si el correo corresponde a una cuenta habilitada, recibirás las instrucciones. Revisa también la carpeta de correo no deseado.',
    href: '/confirmar-correo?tipo=recovery',
    linkLabel: 'Introducir el código',
  }
  if (!email.success) return answer
  const client = await authActionClient()
  try {
    // La cuota y protección contra abuso se aplican en Auth, también frente a llamadas directas.
    await client.auth.resetPasswordForEmail(email.data, {
      redirectTo: `${runtime.appOrigin}/confirmar-correo?tipo=recovery`,
    })
  } catch {
    /* Respuesta indistinguible para no revelar si existe la cuenta. */
  }
  return answer
}
