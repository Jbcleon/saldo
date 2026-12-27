import {
  type AcknowledgeDetection,
  type AcknowledgedDetection,
  type CalendarDate,
  type DetectedImport,
  type DetectionPage,
  type DetectionQuery,
  fail,
  type ImportBasis,
  ok,
  type ReceiveImportRequest,
  type Result,
} from '@/contracts'
import type { ImportStore } from '../ports'

/** Cola de hechos detectados; el propietario se resuelve por la sesión del adaptador. */
export interface DetectionStore {
  read(query: DetectionQuery): Promise<Result<DetectionPage>>
  acknowledge(request: AcknowledgeDetection): Promise<Result<AcknowledgedDetection>>
}

type ReceiptCounts = { received: number; known: number }
type RecentReceipts = ReceiptCounts & { historical: number; hasMore: boolean }

export type OpeningBasis = Pick<ImportBasis, 'accounts' | 'links' | 'balanceCuts'>
type OpeningDecision = 'recent' | 'same_day' | 'historical'

/** Los cortes cubren el día completo. La apertura puede haber ocurrido durante ese día. */
export function openingDecision(
  request: ReceiveImportRequest,
  basis: OpeningBasis,
  isAfterOpeningTime?: (on: CalendarDate, accounts: ReadonlyArray<ImportBasis['accounts'][number]>) => boolean,
): OpeningDecision {
  let decision: OpeningDecision = 'recent'
  for (const { account, records } of request.sections) {
    const linked = basis.links.find(
      (link) => link.institutionId === request.institutionId && link.ref === account.ref && link.unit === account.unit,
    )
    const eligible = basis.accounts.filter(
      (item) =>
        item.status === 'open' &&
        item.unit === account.unit &&
        account.products.includes(item.productKind) &&
        (!linked || item.accountId === linked.accountId),
    )
    // Si falta el vínculo, un corte de cualquiera de las cuentas posibles protege el saldo ya cubierto.
    const cutoff = basis.balanceCuts
      ?.filter(({ accountId }) => eligible.some((item) => item.accountId === accountId))
      .reduce<CalendarDate | null>(
        (latest, { through }) => (latest === null || through > latest ? through : latest),
        null,
      )
    const first = eligible.reduce<CalendarDate | null>(
      (earliest, item) => (earliest === null || item.openedOn < earliest ? item.openedOn : earliest),
      null,
    )
    if (first === null) return 'historical'
    for (const { content } of records) {
      if (content.type !== 'movement') return 'historical'
      const { postedOn } = content.movement
      if (postedOn < first || (cutoff && postedOn <= cutoff)) return 'historical'
      if (eligible.some(({ openedOn }) => openedOn === postedOn) && !isAfterOpeningTime?.(postedOn, eligible)) {
        decision = 'same_day'
      }
    }
  }
  return decision
}

function isOutlook(request: ReceiveImportRequest) {
  return request.connection.channel === 'email' && request.connection.provider === 'outlook'
}

async function receiveOne(detections: DetectionStore, imports: Pick<ImportStore, 'receive'>, row: DetectedImport) {
  if (
    row.kind !== 'ready' ||
    !row.request ||
    row.request.document.key !== row.sourceKey ||
    row.request.connection.provider !== row.provider
  )
    return fail('unavailable', 'detection')
  const accepted = await imports.receive(row.request)
  if (!accepted.ok) return accepted
  const acknowledged = await detections.acknowledge({ detectionId: row.id, batchId: accepted.value.batchId })
  if (!acknowledged.ok) return acknowledged
  const { outcome, added, known } = accepted.value
  return ok({ received: outcome === 'created' ? added : 0, known: known + (outcome === 'replayed' ? added : 0) })
}

/** El propietario confirma que este aviso concreto no estaba incluido en el saldo inicial. */
export async function receiveSameDayOutlook(
  detections: DetectionStore,
  imports: Pick<ImportStore, 'receive'>,
  basis: OpeningBasis,
  query: { after: string | null; id: string },
): Promise<Result<ReceiptCounts>> {
  const page = await detections.read({ after: query.after, kind: 'ready' })
  if (!page.ok) return page
  const row = page.value.records.find(({ id }) => id === query.id)
  if (
    row?.request?.sections.length !== 1 ||
    row.request.sections[0]?.records.length !== 1 ||
    !isOutlook(row.request) ||
    openingDecision(row.request, basis) !== 'same_day'
  ) {
    return fail('not_found', 'detection')
  }
  return receiveOne(detections, imports, row)
}

async function receiveVisible(
  detections: DetectionStore,
  imports: Pick<ImportStore, 'receive'>,
  include: (request: ReceiveImportRequest, row: DetectedImport) => boolean | Promise<boolean>,
  expiresAt: number | null,
): Promise<Result<RecentReceipts>> {
  let after: string | null = null
  let received = 0
  let known = 0
  let historical = 0
  do {
    const result = await detections.read({ after, kind: 'ready' })
    if (!result.ok) return result
    const page: DetectionPage = result.value
    for (const row of page.records) {
      if (expiresAt !== null && Date.now() >= expiresAt) return ok({ received, known, historical, hasMore: true })
      if (
        row.kind !== 'ready' ||
        !row.request ||
        row.request.document.key !== row.sourceKey ||
        row.request.connection.provider !== row.provider
      )
        return fail('unavailable', 'detection')
      const included = await include(row.request, row)
      if (expiresAt !== null && Date.now() >= expiresAt) return ok({ received, known, historical, hasMore: true })
      if (!included) {
        historical++
        continue
      }
      const accepted = await receiveOne(detections, imports, row)
      if (!accepted.ok) return accepted
      received += accepted.value.received
      known += accepted.value.known
    }
    after = page.next
  } while (after !== null && expiresAt !== null && Date.now() < expiresAt)
  return ok({ received, known, historical, hasMore: after !== null })
}

/** Usa la recepción existente: nunca confirma asientos. Un ACK interrumpido se reintenta con la misma identidad de fuente. */
export async function receiveDetections(
  detections: DetectionStore,
  imports: Pick<ImportStore, 'receive'>,
): Promise<Result<ReceiptCounts>> {
  const result = await receiveVisible(detections, imports, () => true, null)
  if (!result.ok) return result
  const { received, known } = result.value
  return ok({ received, known })
}

/** Separa el historial del saldo inicial y procesa los avisos posteriores por lote. */
export function receiveRecentOutlook(
  detections: DetectionStore,
  imports: Pick<ImportStore, 'receive'>,
  basis: OpeningBasis,
  checkTime?: (row: DetectedImport) => Promise<Parameters<typeof openingDecision>[2]>,
): Promise<Result<RecentReceipts>> {
  return receiveVisible(
    detections,
    imports,
    async (request, row) => {
      if (!isOutlook(request)) return false
      const decision = openingDecision(request, basis)
      if (decision !== 'same_day' || !checkTime) return decision === 'recent'
      return openingDecision(request, basis, await checkTime(row)) === 'recent'
    },
    Date.now() + 30_000,
  )
}
