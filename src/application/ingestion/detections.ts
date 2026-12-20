import {
  type AcknowledgeDetection,
  type AcknowledgedDetection,
  type DetectionPage,
  type DetectionQuery,
  fail,
  ok,
  type Result,
} from '@/contracts'
import type { ImportStore } from '../ports'

/** Cola de hechos detectados; el propietario se resuelve por la sesión del adaptador. */
export interface DetectionStore {
  read(query: DetectionQuery): Promise<Result<DetectionPage>>
  acknowledge(request: AcknowledgeDetection): Promise<Result<AcknowledgedDetection>>
}

/** Usa la recepción existente: nunca confirma asientos. Un ACK interrumpido se reintenta con la misma identidad de fuente. */
export async function receiveDetections(
  detections: DetectionStore,
  imports: Pick<ImportStore, 'receive'>,
): Promise<Result<{ received: number; known: number }>> {
  const page = await detections.read({ after: null, kind: 'ready' })
  if (!page.ok) return page
  let received = 0,
    known = 0
  for (const row of page.value.records) {
    if (
      row.kind !== 'ready' ||
      !row.request ||
      row.request.document.key !== row.sourceKey ||
      row.request.connection.provider !== row.provider
    )
      return fail('unavailable', 'detection')
    const result = await imports.receive(row.request)
    if (!result.ok) return result
    const acknowledged = await detections.acknowledge({ detectionId: row.id, batchId: result.value.batchId })
    if (!acknowledged.ok) return acknowledged
    received += result.value.outcome === 'created' ? result.value.added : 0
    known += result.value.known + (result.value.outcome === 'replayed' ? result.value.added : 0)
  }
  return ok({ received, known })
}
