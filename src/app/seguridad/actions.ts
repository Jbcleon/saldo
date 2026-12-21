'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { deploymentOf } from '@/infrastructure/deployment'
import { signedActionClient } from '../_auth/action-client'

export type Enrollment =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'ready'; factorId: string; secret: string; qr: string }

export async function enrollFactor(): Promise<Enrollment> {
  const client = await signedActionClient()
  const { data, error } = await client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: `Saldo ${crypto.randomUUID().slice(0, 8)}`,
  })
  if (error || !data)
    return { status: 'error', message: 'No fue posible preparar el autenticador. Inténtalo nuevamente.' }
  return {
    status: 'ready',
    factorId: data.id,
    secret: data.totp.secret,
    qr: data.totp.qr_code,
  }
}

export async function verifyFactor(_previous: FormState, form: FormData): Promise<FormState> {
  const factorId = form.get('factorId'),
    code = form.get('code')
  if (
    typeof factorId !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(factorId) ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  )
    return { status: 'error', message: 'Ingresa el código de seis dígitos de tu autenticador.' }
  const client = await signedActionClient()
  const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code })
  if (error)
    return { status: 'error', message: 'El código no es válido o venció. Usa el código actual e inténtalo nuevamente.' }
  // La base conserva la exigencia incluso si se retira el último factor fuera de la aplicación.
  const { error: policyError } = await client.rpc('require_space_mfa', { request: {} })
  if (policyError)
    return {
      status: 'error',
      message: 'Se verificó el código, pero no fue posible guardar la protección. Inténtalo nuevamente.',
    }
  revalidatePath('/', 'layout')
  const deployment = deploymentOf(process.env)
  if (form.get('continueTo') === 'password' && deployment.accountLifecycle) redirect('/seguridad/clave')
  redirect(deployment.kind === 'candidate' ? '/comenzar' : '/')
}

export async function removeFactor(_previous: FormState, form: FormData): Promise<FormState> {
  const client = await signedActionClient()
  const { data: level, error: levelError } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  const { data, error } = await client.auth.mfa.listFactors()
  const factorId = form.get('factorId')
  if (
    levelError ||
    level?.currentLevel !== 'aal2' ||
    error ||
    !data ||
    typeof factorId !== 'string' ||
    !data.totp.some((f) => f.id === factorId) ||
    data.totp.length < 2
  )
    return { status: 'error', message: 'Verifica tu sesión y agrega otro autenticador antes de retirar este.' }
  const removed = await client.auth.mfa.unenroll({ factorId })
  if (removed.error) return { status: 'error', message: 'No fue posible retirar el autenticador.' }
  revalidatePath('/seguridad')
  return { status: 'done', message: 'Autenticador retirado. Se conserva el segundo factor.' }
}
