import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Institution } from '@/application/ingestion/adapters'
import { prepareFeedItem } from '@/application/ingestion/prepare'
import type { DetectedImport, Instant } from '@/contracts'
import { toLabel } from '@/domain/ingestion/text'
import { bankMailCandidate } from './bank-candidates'
import { type GraphMailboxClient, type GraphMailChange, GraphReadError } from './graph-http'
import { graphMessage } from './outlook'

export type MailCheckpoint = { phase: 'history' | 'delta'; page: string | null; cursor: string | null }
export type MailJob = {
  period: { from: Instant; to: Instant }
  /** Comienzo de captura incremental, fijado al configurar la fuente; no es un saldo ni cobertura bancaria oficial. */
  liveFrom: Instant
  checkpoint: MailCheckpoint
  /** Huella de la configuración de lectores aprobada en servidor. */
  readerVersion: string
  approvedSources: readonly { id: string; version: number }[]
}
export type MailDetection = Omit<DetectedImport, 'id'>
/** El adaptador resuelve el propietario desde una concesión técnica fijada en servidor, nunca de un mensaje o argumento. */
export interface MailJobWriter {
  known(keys: readonly string[]): Promise<readonly string[]>
  /** Filas y avance se confirman juntos, con lease vigente y sin permitir escrituras financieras. */
  commit(rows: readonly MailDetection[], checkpoint: MailCheckpoint, reset?: boolean): Promise<void>
  fail(reason: 'unauthorized' | 'unavailable'): Promise<void>
}
export type MailWorkerResult = { state: 'partial' | 'current' | 'failed'; detected: number }
const keyOf = (id: string) => createHash('sha256').update(`outlook\0${id}`).digest('hex')

/** Ejecución acotada y recuperable: metadatos primero, cuerpos solo de candidatos con lectores aprobados. */
export async function processMailbox(
  client: Pick<GraphMailboxClient, 'history' | 'changes' | 'message'>,
  writer: MailJobWriter,
  job: MailJob,
  institutions: readonly Institution[],
  limits: { pages?: number; milliseconds?: number; now?: () => number } = {},
): Promise<MailWorkerResult> {
  const now = limits.now ?? Date.now
  const pages = limits.pages ?? 25,
    milliseconds = limits.milliseconds ?? 150000
  if (
    !Number.isInteger(pages) ||
    pages < 1 ||
    pages > 200 ||
    !Number.isFinite(milliseconds) ||
    milliseconds < 1 ||
    milliseconds > 180000
  )
    throw new Error('Límite de sincronización inválido')
  if (!/^[a-f0-9]{64}$/.test(job.readerVersion)) throw new Error('Configuración de lectores inválida')
  const deadline = now() + milliseconds
  let checkpoint = { ...job.checkpoint },
    detected = 0
  const approved = new Set(job.approvedSources.map(({ id, version }) => `${id}@${version}`))
  const adaptersOf = (institution: Institution) =>
    institution.mails.filter(
      (adapter) => adapter.profile.evidence !== 'synthetic' && approved.has(`${adapter.profile.id}@${adapter.version}`),
    )
  let buffered: MailDetection[] = [],
    saving = false
  const canReadBodies = institutions.some((institution) => adaptersOf(institution).length > 0)
  try {
    for (let page = 0; page < pages; page++) {
      if (now() >= deadline) return { state: 'partial', detected }
      const history = checkpoint.phase === 'history'
      const result = history
        ? await client.history(job.period, checkpoint.page)
        : await client.changes(checkpoint.page ?? checkpoint.cursor)
      const relevant = result.items.filter(
        (item) =>
          !item['@removed'] &&
          'receivedDateTime' in item &&
          (history || item.receivedDateTime >= job.liveFrom) &&
          bankMailCandidate(item.from?.emailAddress?.address ?? '', item.subject ?? '') !== null,
      )
      const known = new Set(await writer.known([...new Set(relevant.map((item) => keyOf(item.id)))]))
      const rows: MailDetection[] = []
      buffered = rows
      let partial = false
      for (const change of relevant) {
        if (now() >= deadline) {
          partial = true
          break
        }
        if (!('receivedDateTime' in change)) continue
        const item = change as Extract<GraphMailChange, { receivedDateTime: string }>
        const sourceKey = keyOf(item.id)
        if (known.has(sourceKey)) continue
        known.add(sourceKey)
        const candidate = bankMailCandidate(item.from?.emailAddress?.address ?? '', item.subject ?? '')
        const base: MailDetection = {
          provider: 'outlook',
          sourceKey,
          reference: item.id,
          name: toLabel(item.subject ?? '') || 'Aviso bancario',
          receivedAt: item.receivedDateTime,
          kind: candidate === 'statement' ? 'document' : 'unrecognized',
          request: null,
        }
        if (candidate === 'notice' && canReadBodies) {
          let message: ReturnType<typeof graphMessage> = null
          try {
            message = graphMessage(await client.message(item.id))
          } catch (error) {
            if (
              !(error instanceof z.ZodError) &&
              !(error instanceof GraphReadError && [404, 410, 413].includes(error.status))
            )
              throw error
          }
          if (message) {
            if (!message.value.authenticated) base.kind = 'untrusted'
            else {
              const prepared = prepareFeedItem(
                { ...message, key: sourceKey },
                { channel: 'email', provider: 'outlook' },
                institutions,
                adaptersOf,
              )
              if (prepared.ok) {
                base.kind = 'ready'
                base.request = prepared.value
              }
            }
          }
        }
        rows.push(base)
      }
      const next: MailCheckpoint = partial
        ? checkpoint
        : history
          ? { phase: result.next === null ? 'delta' : 'history', page: result.next, cursor: null }
          : { phase: 'delta', page: result.next, cursor: 'cursor' in result ? result.cursor : null }
      saving = true
      await writer.commit(rows, next)
      saving = false
      buffered = []
      detected += rows.length
      checkpoint = next
      if (partial) return { state: 'partial', detected }
      if (!history && result.next === null) return { state: 'current', detected }
    }
    return { state: 'partial', detected }
  } catch (error) {
    const unauthorized = error instanceof GraphReadError && [401, 403].includes(error.status)
    if (buffered.length > 0 && !saving && !unauthorized) {
      try {
        await writer.commit(buffered, checkpoint)
        detected += buffered.length
      } catch {
        /* Persistencia incierta: no avanzar el punto. */
      }
    }
    if (checkpoint.phase === 'delta' && error instanceof GraphReadError && error.status === 410) {
      // El proveedor olvidó el cursor: reenumerar sin borrar evidencias ni movimientos ya recibidos.
      await writer.commit([], { phase: 'history', page: null, cursor: null }, true)
      return { state: 'partial', detected }
    }
    await writer.fail(
      error instanceof GraphReadError && [401, 403].includes(error.status) ? 'unauthorized' : 'unavailable',
    )
    return { state: 'failed', detected }
  }
}
