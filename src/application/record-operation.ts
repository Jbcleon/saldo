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

/** La revisión se confirma en su propia cola; jamás se envía al ledger una propuesta incompleta. */
export async function recordOperation(
  command: RecordOperation,
  ports: { reader: Pick<LedgerReader, 'operationBasis'>; ledger: Pick<LedgerWriter, 'post'>; review: ReviewWriter },
): Promise<Result<OperationOutcome>> {
  const parsed = RecordOperationSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  const operation = parsed.data
  const basis = await ports.reader.operationBasis({
    accountIds: 'amountOut' in operation ? [operation.fromAccountId, operation.toAccountId] : [operation.accountId],
    quotesOn: operation.occurredOn,
    relatedEntryId: operation.type === 'refund' ? operation.relatedEntryId : null,
  })
  if (!basis.ok) return basis
  const context = operationContext(basis.value)
  const built = buildOperation(operation, context)
  if (!built.ok) {
    if (built.error.code !== 'review_required') return built
    const queued = await ports.review.enqueue({ operation, reason: built.error.detail ?? 'financial_evidence_missing' })
    return queued.ok ? ok({ state: 'needs_review', review: queued.value }) : queued
  }
  const validated = validatePostRequest(
    { idempotency: operation.idempotency, draft: built.value.draft, basis: built.value.basis },
    context,
  )
  if (!validated.ok) return validated
  const posted = await ports.ledger.post(validated.value)
  return posted.ok ? ok({ state: 'posted', posted: posted.value }) : posted
}
