'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { beginOutlookAuthorization } from '@/infrastructure/ingestion/mail/authorization'
import { withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'
import { signedActionClient } from '../../_auth/action-client'

export async function connectOutlook(_previous: FormState): Promise<FormState> {
  const client = await signedActionClient()
  let url: string
  try {
    const session = await verifiedMailSession(client)
    url = await withOutlookStore(process.env, session, (store, config) => beginOutlookAuthorization(config, store))
  } catch {
    return {
      status: 'error',
      message: 'No fue posible iniciar la conexión. Verifica tu sesión con MFA e inténtalo nuevamente.',
    }
  }
  redirect(url)
}

export async function disconnectOutlook(_previous: FormState): Promise<FormState> {
  const client = await signedActionClient()
  try {
    const session = await verifiedMailSession(client)
    await withOutlookStore(process.env, session, (store) => store.disconnect())
  } catch {
    return {
      status: 'error',
      message: 'No fue posible desconectar Outlook. Verifica tu sesión e inténtalo nuevamente.',
    }
  }
  revalidatePath('/automatizacion')
  return { status: 'done', message: 'Outlook desconectado. Saldo eliminó su autorización guardada.' }
}
