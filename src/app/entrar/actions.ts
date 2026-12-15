'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { runtimeOf } from '@/infrastructure/runtime'
import { createPrivateClient } from '@/infrastructure/supabase/client'

async function actionClient() {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private' || (await headers()).get('origin') !== runtime.appOrigin)
    throw new Error('Solicitud de acceso no válida')
  const jar = await cookies()
  return createPrivateClient(runtime, {
    getAll: () => jar.getAll(),
    // El proxy establece no-store para todas las respuestas de acciones, también al iniciar sesión.
    setAll: (changes) => {
      for (const { name, value, options } of changes) jar.set(name, value, options)
    },
  })
}

export async function signIn(_previous: FormState, form: FormData): Promise<FormState> {
  const email = form.get('email')
  const password = form.get('password')
  const failed: FormState = {
    status: 'error',
    message: 'No fue posible iniciar sesión. Revisa tus datos e inténtalo más tarde.',
  }
  if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || password.length > 1024)
    return failed
  const client = await actionClient()
  try {
    const { data, error } = await client.auth.signInWithPassword({ email, password })
    if (error || !data.user) return failed
  } catch {
    return failed
  }
  redirect('/')
}

export async function signOut() {
  const client = await actionClient()
  // Cierra las sesiones del usuario en sus dispositivos y borra la cookie de este navegador.
  const { error } = await client.auth.signOut({ scope: 'global' })
  if (error) throw new Error('No fue posible cerrar la sesión. Inténtalo nuevamente.')
  redirect('/entrar')
}
