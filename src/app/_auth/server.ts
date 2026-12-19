import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { SpaceSchema } from '@/contracts'
import { requireFinancialDeployment } from '@/infrastructure/deployment'
import { runtimeOf } from '@/infrastructure/runtime'
import { needsSecondFactor } from '@/infrastructure/supabase/access'
import { createPrivateClient } from '@/infrastructure/supabase/client'

/** RSC solo lee: el proxy renueva; cada petición tiene su propio cliente. */
export const authOnlyClient = cache(async () => {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private') throw new Error('El espacio privado no está configurado')
  const jar = await cookies()
  const client = createPrivateClient(runtime, { getAll: () => jar.getAll(), setAll: () => {} })
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) redirect('/entrar')
  return client
})

export const authenticatedClient = cache(async () => {
  requireFinancialDeployment(process.env)
  const client = await authOnlyClient()
  if (await needsSecondFactor(client)) redirect('/verificar')
  const { data, error } = await client.rpc('read_space', { request: {} })
  if (error?.message === 'unauthenticated') redirect('/entrar')
  if (error) throw new Error('No fue posible comprobar el espacio financiero')
  const space = SpaceSchema.parse(data)
  if (space.state === 'uninitialized') redirect('/comenzar')
  return client
})
