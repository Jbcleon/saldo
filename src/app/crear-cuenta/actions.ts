'use server'

import type { FormState } from '@/components/forms/state'
import { deploymentOf } from '@/infrastructure/deployment'
import { AccessEmail, NewPassword } from '@/infrastructure/supabase/account-policy'
import { authActionClient } from '../_auth/action-client'
import { requireAccountLifecycle } from '../_auth/lifecycle'

export async function registerAccount(_previous: FormState, form: FormData): Promise<FormState> {
  const runtime = requireAccountLifecycle()
  const failed: FormState = {
    status: 'error',
    message: 'El registro público no está disponible. Accede mediante una invitación.',
  }
  if (!deploymentOf(process.env).publicRegistration) return failed
  const email = AccessEmail.safeParse(form.get('email')),
    password = NewPassword.safeParse(form.get('password'))
  const captcha = form.get('captchaToken')
  if (
    !email.success ||
    !password.success ||
    password.data !== form.get('confirmation') ||
    typeof captcha !== 'string' ||
    captcha.length < 10 ||
    captcha.length > 4096
  )
    return { status: 'error', message: 'Revisa el correo, la contraseña y la verificación antes de continuar.' }
  const client = await authActionClient()
  try {
    const { data, error } = await client.auth.signUp({
      email: email.data,
      password: password.data,
      options: { captchaToken: captcha, emailRedirectTo: `${runtime.appOrigin}/confirmar-correo?tipo=signup` },
    })
    if (error)
      return {
        status: 'error',
        message: 'No fue posible completar la solicitud. Revisa los datos o inténtalo más tarde.',
      }
    // La configuración debe exigir confirmación. No se conserva una sesión autoconfirmada por error.
    if (data.session) {
      await client.auth.signOut({ scope: 'local' })
      return failed
    }
  } catch {
    return failed
  }
  return {
    status: 'done',
    message: 'Si la solicitud corresponde, recibirás un código para verificar tu correo.',
    href: '/confirmar-correo?tipo=signup',
    linkLabel: 'Verificar mi correo',
  }
}
