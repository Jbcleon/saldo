'use server'

import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { deploymentOf } from '@/infrastructure/deployment'
import { authActionClient, signedActionClient } from '../_auth/action-client'

export async function signIn(_previous: FormState, form: FormData): Promise<FormState> {
  const email = form.get('email')
  const password = form.get('password')
  const failed: FormState = {
    status: 'error',
    message: 'No fue posible iniciar sesión. Revisa tus datos e inténtalo más tarde.',
  }
  if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || password.length > 1024)
    return failed
  const client = await authActionClient()
  try {
    const { data, error } = await client.auth.signInWithPassword({ email, password })
    if (error || !data.user) return failed
  } catch {
    return failed
  }
  redirect(deploymentOf(process.env).kind === 'candidate' ? '/comenzar' : '/')
}

export async function signOut() {
  const client = await authActionClient()
  // Cierra las sesiones del usuario en sus dispositivos y borra la cookie de este navegador.
  const { error } = await client.auth.signOut({ scope: 'global' })
  if (error) throw new Error('No fue posible cerrar la sesión. Inténtalo nuevamente.')
  redirect('/entrar')
}

export async function signOutCurrent() {
  const client = await signedActionClient()
  const { error } = await client.auth.signOut({ scope: 'local' })
  if (error) throw new Error('No fue posible cerrar esta sesión. Inténtalo nuevamente.')
  redirect('/entrar')
}

export async function signOutOthers(): Promise<FormState> {
  const client = await signedActionClient()
  const { error } = await client.auth.signOut({ scope: 'others' })
  return error
    ? { status: 'error', message: 'No fue posible revocar las otras sesiones. Inténtalo nuevamente.' }
    : { status: 'done', message: 'Las otras sesiones fueron revocadas. Esta continúa abierta.' }
}
