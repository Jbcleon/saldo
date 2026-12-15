import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { runtimeOf } from '@/infrastructure/runtime'
import { createPrivateClient } from '@/infrastructure/supabase/client'

/** RSC solo lee: el proxy refresca antes de renderizar; las acciones usan su propio cliente escribible. */
export const authenticatedClient = cache(async () => {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private') throw new Error('El espacio privado no está configurado')
  const jar = await cookies()
  const client = createPrivateClient(runtime, { getAll: () => jar.getAll(), setAll: () => {} })
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) redirect('/entrar')
  return client
})
