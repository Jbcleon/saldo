'use server'

import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { deploymentOf } from '@/infrastructure/deployment'
import { AccessEmail, EmailCode, EmailPurpose } from '@/infrastructure/supabase/account-policy'
import { authActionClient } from '../_auth/action-client'
import { requireAccountLifecycle } from '../_auth/lifecycle'

export async function confirmEmail(_previous: FormState, form: FormData): Promise<FormState> {
  requireAccountLifecycle()
  const email = AccessEmail.safeParse(form.get('email'))
  const token = EmailCode.safeParse(form.get('code'))
  const purpose = EmailPurpose.safeParse(form.get('purpose'))
  const failed: FormState = {
    status: 'error',
    message: 'No fue posible verificar el código. Revisa el correo, el código y su vigencia.',
  }
  if (
    !email.success ||
    !token.success ||
    !purpose.success ||
    (purpose.data === 'signup' && !deploymentOf(process.env).publicRegistration)
  )
    return failed
  const client = await authActionClient()
  try {
    const { data, error } = await client.auth.verifyOtp({ email: email.data, token: token.data, type: purpose.data })
    if (error || !data.user?.email_confirmed_at || !data.session) return failed
  } catch {
    return failed
  }
  // Ni la invitación ni recuperar correo sustituyen al autenticador.
  redirect(purpose.data === 'signup' ? '/comenzar' : '/seguridad/clave')
}
