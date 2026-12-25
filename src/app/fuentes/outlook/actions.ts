'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { receiveRecentOutlook } from '@/application/ingestion/detections'
import { mailHistoryPeriod } from '@/application/ingestion/history-period'
import type { FormState } from '@/components/forms/state'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { beginOutlookAuthorization } from '@/infrastructure/ingestion/mail/authorization'
import { type GraphFolder, GraphMailboxClient } from '@/infrastructure/ingestion/mail/graph-http'
import { PostgresMailSources } from '@/infrastructure/ingestion/mail/jobs'
import { withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'
import { signedActionClient } from '../../_auth/action-client'
import { getSession } from '../../_data/reader'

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

/** La configuración y las lecturas del buzón comparten el gate persistente y la sesión MFA real. */
async function withSource<T>(
  run: (sources: PostgresMailSources, mailbox: (folder: string) => GraphMailboxClient) => Promise<T>,
): Promise<T> {
  if (process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') throw new Error('Fuente no habilitada')
  const client = await signedActionClient(),
    proof = await verifiedMailSession(client)
  return withOutlookStore(process.env, proof, async (store, config, db) => {
    const sources = new PostgresMailSources(db, proof)
    if (!(await sources.status()).enabled || !(await store.status()).connected) throw new Error('Fuente no habilitada')
    const abort = AbortSignal.timeout(25000)
    const send: typeof fetch = (input, init) =>
      fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([abort, init.signal]) : abort })
    let token: string | null = null
    const access = async () => {
      token ??= await store.accessToken(config, send)
      return token
    }
    return run(sources, (folder) => new GraphMailboxClient(folder, access, send))
  })
}

export async function listOutlookFolders(parent: string | null): Promise<{ folders: GraphFolder[]; error: boolean }> {
  try {
    return await withSource(async (_sources, mailbox) => {
      const folders: GraphFolder[] = [],
        graph = mailbox('inbox')
      let page: string | null = null
      for (let i = 0; i < 3; i++) {
        const result = await graph.folders(parent, page)
        folders.push(...result.folders)
        if (!result.next) return { folders, error: false }
        page = result.next
      }
      throw new Error('Demasiadas carpetas en este nivel')
    })
  } catch {
    return { folders: [], error: true }
  }
}

export async function configureOutlookHistory(_previous: FormState, form: FormData): Promise<FormState> {
  try {
    const folder = form.get('folder'),
      from = form.get('from'),
      through = form.get('through')
    if (typeof folder !== 'string' || typeof from !== 'string' || typeof through !== 'string') throw new Error()
    const period = mailHistoryPeriod(from, through)
    await withSource(async (sources, mailbox) => {
      await mailbox(folder).folderInfo()
      await sources.configure({ folder, ...period })
    })
  } catch {
    return { status: 'error', message: 'No se guardó el histórico. Revisa la carpeta, las fechas y tu conexión.' }
  }
  revalidatePath('/automatizacion')
  return { status: 'done', message: 'Histórico programado. Los movimientos detectados requerirán revisión.' }
}

export async function syncOutlookNow(_previous: FormState): Promise<FormState> {
  try {
    await withSource(async (sources) => {
      await sources.sync()
    })
  } catch {
    return { status: 'error', message: 'No se pudo programar la revisión. Comprueba tu conexión con Outlook.' }
  }
  revalidatePath('/automatizacion')
  return { status: 'done', message: 'La revisión seguirá aunque cierres esta página.' }
}

export async function reviewOutlookDetections(_previous: FormState): Promise<FormState> {
  try {
    if (process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') throw new Error()
    const client = await signedActionClient()
    await verifiedMailSession(client)
    const session = getSession()
    if (!session) throw new Error()
    const basis = await session.imports.basis()
    if (!basis.ok) throw new Error()
    const result = await receiveRecentOutlook(createDetectionStore(client), session.imports, basis.value)
    if (!result.ok) throw new Error()
    revalidatePath('/automatizacion')
    return {
      status: 'done',
      message: [
        result.value.received === 0
          ? 'No hay movimientos nuevos por confirmar.'
          : result.value.received === 1
            ? 'Hay un movimiento listo en Por confirmar.'
            : `Hay ${result.value.received} movimientos listos en Por confirmar.`,
        result.value.hasMore ? 'Vuelve a buscar para seguir revisando los avisos.' : '',
      ]
        .filter(Boolean)
        .join(' '),
    }
  } catch {
    return { status: 'error', message: 'No se pudieron preparar las detecciones. Lo ya recibido se conserva.' }
  }
}
