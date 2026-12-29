'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { noticeAfterOpening } from '@/application/dates'
import { type OpeningBasis, receiveRecentOutlook, receiveSameDayOutlook } from '@/application/ingestion/detections'
import { mailHistoryPeriod } from '@/application/ingestion/history-period'
import type { FormState } from '@/components/forms/state'
import { type DetectedImport, DetectionQuerySchema } from '@/contracts'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { beginOutlookAuthorization } from '@/infrastructure/ingestion/mail/authorization'
import { type GraphFolder, GraphMailboxClient } from '@/infrastructure/ingestion/mail/graph-http'
import { PostgresMailSources } from '@/infrastructure/ingestion/mail/jobs'
import { graphMessage } from '@/infrastructure/ingestion/mail/outlook'
import { withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'
import { parseNoticeTime } from '@/infrastructure/ingestion/values'
import { authActionClient, signedActionClient } from '../../_auth/action-client'
import { getSession } from '../../_data/reader'
import type { OutlookProgress, ReceiptResult } from './sync-progress'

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
  timeoutMs = 25_000,
): Promise<T> {
  if (process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') throw new Error('Fuente no habilitada')
  const client = await signedActionClient(),
    proof = await verifiedMailSession(client)
  return withOutlookStore(process.env, proof, async (store, config, db) => {
    const sources = new PostgresMailSources(db, proof)
    if (!(await sources.status()).enabled || !(await store.status()).connected) throw new Error('Fuente no habilitada')
    const abort = AbortSignal.timeout(timeoutMs)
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

async function withSyncSource<T>(run: (sources: PostgresMailSources) => Promise<T>): Promise<T> {
  if (process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') throw new Error()
  const proof = await verifiedMailSession(await authActionClient())
  return withOutlookStore(process.env, proof, (_store, _config, db) => run(new PostgresMailSources(db, proof)))
}

function outlookProgress({ enabled, job }: Awaited<ReturnType<PostgresMailSources['status']>>): OutlookProgress | null {
  if (!enabled || !job) return null
  const { detected, lastSyncedAt, running, error } = job
  return { detected, lastSyncedAt, running, error }
}

export async function syncOutlookNow(): Promise<
  { status: 'scheduled'; progress: OutlookProgress } | { status: 'error'; message: string }
> {
  try {
    const progress = await withSyncSource(async (sources) => {
      const current = outlookProgress(await sources.status())
      if (!current || current.error === 'unauthorized') throw new Error()
      return outlookProgress(await sources.sync())
    })
    if (!progress) throw new Error()
    return { status: 'scheduled', progress }
  } catch {
    return { status: 'error', message: 'No se pudo programar la revisión. Comprueba tu conexión con Outlook.' }
  }
}

export async function outlookSyncProgress(): Promise<OutlookProgress | null> {
  try {
    return await withSyncSource(async (sources) => outlookProgress(await sources.status()))
  } catch {
    return null
  }
}

const OpeningRows = z.array(
  z.object({
    occurred_on: z.string(),
    recorded_at: z.string(),
    postings: z.array(z.object({ account_id: z.uuid() })),
  }),
)

async function readOpeningTimes(client: Awaited<ReturnType<typeof signedActionClient>>) {
  const { data, error } = await client
    .from('journal_entries')
    .select('occurred_on,recorded_at,postings!inner(account_id)')
    .eq('kind', 'opening')
  if (error) throw error
  return OpeningRows.parse(data)
}

async function outlookNoticeTime(row: DetectedImport) {
  return withSource(async (sources, mailbox) => {
    const { job } = await sources.status()
    if (!job) return null
    const item = graphMessage(await mailbox(job.folder).message(row.reference))
    return item?.value.authenticated ? item.value.text : null
  }, 4_000)
}

function checkOpeningTime(client: Awaited<ReturnType<typeof signedActionClient>>) {
  let openings: ReturnType<typeof readOpeningTimes> | undefined
  return async (row: DetectedImport) => {
    try {
      openings ??= readOpeningTimes(client)
      const [entries, text] = await Promise.all([openings, outlookNoticeTime(row)])
      if (!text) return undefined
      return (on: string, accounts: ReadonlyArray<OpeningBasis['accounts'][number]>) => {
        const time = parseNoticeTime(text, on)
        return (
          time !== null &&
          accounts.every(
            ({ accountId, openedOn }) =>
              openedOn < on ||
              (openedOn === on &&
                entries.some(
                  (entry) =>
                    entry.occurred_on === on &&
                    entry.postings.some(({ account_id }) => account_id === accountId) &&
                    noticeAfterOpening(on, time, entry.recorded_at),
                )),
          )
        )
      }
    } catch {
      // La detección original queda disponible para revisión manual.
      return undefined
    }
  }
}

export async function prepareSameDayOutlook(_previous: FormState, form: FormData): Promise<FormState> {
  const id = z.uuid().safeParse(form.get('detectionId'))
  const after = DetectionQuerySchema.shape.after.safeParse(form.get('after') || null)
  if (!id.success || !after.success || form.get('confirm') !== 'yes')
    return { status: 'error', message: 'Indica si el aviso ocurrió después de registrar el saldo inicial.' }
  try {
    if (process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') throw new Error()
    const client = await signedActionClient()
    await verifiedMailSession(client)
    const session = getSession()
    if (!session) throw new Error()
    const basis = await session.imports.basis()
    if (!basis.ok) throw new Error()
    const result = await receiveSameDayOutlook(createDetectionStore(client), session.imports, basis.value, {
      id: id.data,
      after: after.data,
    })
    if (!result.ok) throw new Error()
  } catch {
    return { status: 'error', message: 'El aviso ya no está disponible para preparar. Recarga el historial.' }
  }
  revalidatePath('/movimientos/historial-outlook')
  revalidatePath('/automatizacion')
  redirect('/automatizacion#por-confirmar')
}

export async function reviewOutlookDetections(): Promise<ReceiptResult> {
  try {
    if (process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') throw new Error()
    const client = await authActionClient()
    await verifiedMailSession(client)
    const session = getSession()
    if (!session) throw new Error()
    const basis = await session.imports.basis()
    if (!basis.ok) throw new Error()
    const result = await receiveRecentOutlook(
      createDetectionStore(client),
      session.imports,
      basis.value,
      checkOpeningTime(client),
    )
    if (!result.ok) throw new Error()
    const { received, hasMore } = result.value
    if (received > 0) revalidatePath('/automatizacion')
    return { status: 'prepared', received, hasMore }
  } catch {
    return { status: 'error', message: 'No se pudieron preparar las detecciones. Lo ya recibido se conserva.' }
  }
}
