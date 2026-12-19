'use server'

import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { NewPassword, recentAuthentication } from '@/infrastructure/supabase/account-policy'
import { signedActionClient } from '../../_auth/action-client'
import { requireAccountLifecycle } from '../../_auth/lifecycle'

export async function changePassword(_previous: FormState, form: FormData): Promise<FormState> {
  requireAccountLifecycle()
  const password = NewPassword.safeParse(form.get('password'))
  if (!password.success || password.data !== form.get('confirmation'))
    return {
      status: 'error',
      message: 'Usa una contraseña de 15 a 128 caracteres y repítela sin cambios. Puedes pegarla desde tu gestor.',
    }
  const client = await signedActionClient()
  const { data: identity, error: userError } = await client.auth.getUser()
  const { data: assurance, error: factorError } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (
    userError ||
    !identity.user?.email_confirmed_at ||
    !recentAuthentication(identity.user.last_sign_in_at, new Date()) ||
    factorError ||
    assurance?.currentLevel !== 'aal2'
  )
    return {
      status: 'error',
      message:
        'Vuelve a verificar tu correo o inicia sesión de nuevo y confirma tu autenticador antes de cambiar la contraseña.',
    }
  const { error } = await client.auth.updateUser({ password: password.data })
  if (error)
    return {
      status: 'error',
      message:
        'No fue posible cambiar la contraseña. Usa otra contraseña segura o solicita un nuevo código de recuperación.',
    }
  const signedOut = await client.auth.signOut({ scope: 'global' })
  if (signedOut.error)
    return { status: 'error', message: 'La contraseña cambió. Cierra las sesiones desde Seguridad antes de continuar.' }
  redirect('/entrar')
}
