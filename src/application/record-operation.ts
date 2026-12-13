import {
  fail,
  ok,
  type PostedEntry,
  type QueuedReview,
  type RecordOperation,
  RecordOperationSchema,
  type Result,
} from '@/contracts'
import { buildOperation, operationContext, validatePostRequest } from '@/domain/ledger'
import type { LedgerReader, LedgerWriter, ReviewWriter } from './ports'

export type OperationOutcome =
  { state: 'posted'; posted: PostedEntry } | { state: 'needs_review'; review: QueuedReview }

type Ports = {
  reader: Pick<LedgerReader, 'operationBasis' | 'recorded'>
  ledger: Pick<LedgerWriter, 'post'>
  review: Pick<ReviewWriter, 'enqueue'>
}

/** Lecturas que puede invalidar otra operación simultánea antes de informar `stale_position`. */
const ATTEMPTS = 3

/**
 * Registra una operación o la deriva a revisión; jamás envía al ledger una propuesta incompleta. Es seguro repetirla
 * tras perder la respuesta.
 */
export async function recordOperation(command: RecordOperation, ports: Ports): Promise<Result<OperationOutcome>> {
  const parsed = RecordOperationSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  let result = await attemptOperation(parsed.data, ports)
  for (let n = 1; n < ATTEMPTS && !result.ok && result.error.code === 'stale_position'; n++) {
    result = await attemptOperation(parsed.data, ports)
  }
  return result
}

async function attemptOperation(
  operation: RecordOperation,
  { reader, ledger, review }: Ports,
): Promise<Result<OperationOutcome>> {
  const basis = await reader.operationBasis({
    accountIds: 'amountOut' in operation ? [operation.fromAccountId, operation.toAccountId] : [operation.accountId],
    quotesOn: operation.occurredOn,
    relatedEntryId: operation.type === 'refund' ? operation.relatedEntryId : null,
  })
  // Después de leer los saldos: si aún no está registrada, esos saldos tampoco la incluyen. Al revés, una devolución
  // confirmada entre ambas lecturas se contaría a sí misma.
  const { idempotency, occurredOn, postedOn, description, ...intent } = operation
  const recorded = await reader.recorded({ idempotency, occurredOn, postedOn, description, intent })
  if (!recorded.ok) return recorded
  if (recorded.value !== null) return ok({ state: 'posted', posted: recorded.value })
  if (!basis.ok) return basis

  const context = operationContext(basis.value)
  const built = buildOperation(operation, context)
  if (!built.ok) {
    if (built.error.code !== 'review_required') return built
    const queued = await review.enqueue({ operation, reason: built.error.detail ?? 'financial_evidence_missing' })
    return queued.ok ? ok({ state: 'needs_review', review: queued.value }) : queued
  }
  const request = validatePostRequest({ idempotency, draft: built.value.draft, basis: built.value.basis }, context)
  if (!request.ok) return request
  const posted = await ledger.post(request.value)
  return posted.ok ? ok({ state: 'posted', posted: posted.value }) : posted
}
