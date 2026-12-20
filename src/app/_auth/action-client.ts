import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { runtimeOf } from '@/infrastructure/runtime'
import { createPrivateClient } from '@/infrastructure/supabase/client'

/** Cliente escribible solo para acciones de la misma aplicación; sin credenciales administrativas. */
export async function authActionClient() {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private' || (await headers()).get('origin') !== runtime.appOrigin)
    throw new Error('Solicitud de acceso no válida')
  const jar = await cookies()
  return createPrivateClient(runtime, {
    getAll: () => jar.getAll(),
    setAll: (changes) => {
      for (const { name, value, options } of changes) jar.set(name, value, options)
    },
  })
}

export async function signedActionClient() {
  const client = await authActionClient()
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) redirect('/entrar')
  return client
}
