import {
  type AcknowledgeDetection,
  type AcknowledgedDetection,
  type CalendarDate,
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

/** La fecha inicial de una cuenta es un saldo de referencia y puede incluir todos los cargos de ese día. */
export function isAfterOpening(
  request: ReceiveImportRequest,
  basis: Pick<ImportBasis, 'accounts' | 'links' | 'balanceCuts'>,
): boolean {
  return request.sections.every(({ account, records }) => {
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
    // Si todavía no hay vínculo, un corte de cualquiera de las cuentas posibles protege lo que podría estar incluido.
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
    return (
      first !== null &&
      records.every(
        ({ content }) =>
          content.type === 'movement' &&
          content.movement.postedOn > first &&
          (!cutoff || content.movement.postedOn > cutoff),
      )
    )
  })
}

async function receiveVisible(
  detections: DetectionStore,
  imports: Pick<ImportStore, 'receive'>,
  include: (request: ReceiveImportRequest) => boolean,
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
      if (!include(row.request)) {
        historical++
        continue
      }
      const accepted = await imports.receive(row.request)
      if (!accepted.ok) return accepted
      const acknowledged = await detections.acknowledge({ detectionId: row.id, batchId: accepted.value.batchId })
      if (!acknowledged.ok) return acknowledged
      received += accepted.value.outcome === 'created' ? accepted.value.added : 0
      known += accepted.value.known + (accepted.value.outcome === 'replayed' ? accepted.value.added : 0)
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
  basis: Pick<ImportBasis, 'accounts' | 'links' | 'balanceCuts'>,
): Promise<Result<RecentReceipts>> {
  return receiveVisible(
    detections,
    imports,
    (request) =>
      request.connection.channel === 'email' &&
      request.connection.provider === 'outlook' &&
      isAfterOpening(request, basis),
    Date.now() + 30_000,
  )
}
