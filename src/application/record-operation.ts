import {
  fail,
  type IdempotencyKey,
  ok,
  type PostEntryRequest,
  type PostedEntry,
  type QueuedReview,
  type RecordOperation,
  RecordOperationSchema,
  type Result,
  type ReviewItem,
  type Split,
} from '@/contracts'
import { buildOperation, operationContext, validatePostRequest } from '@/domain/ledger'
import { classifyEntry } from './classify-entry'
import { type Clock, rejectFuture } from './dates'
import type { LedgerReader, LedgerWriter, ReviewReader, ReviewWriter } from './ports'
import { withOfficialQuotes } from './quotes'

/** Puertos para registrar una operación. */
export type RecordPorts = Ports

export type OperationOutcome =
  { state: 'posted'; posted: PostedEntry } | { state: 'needs_review'; review: QueuedReview }

type Reader = Pick<LedgerReader, 'operationBasis' | 'recorded'>
type Ports = {
  reader: Reader
  ledger: Pick<LedgerWriter, 'post'>
  review: Pick<ReviewWriter, 'enqueue'>
}

/** Lecturas que puede invalidar otra operación simultánea antes de informar `stale_position`. */
const ATTEMPTS = 3

async function retryStale<T>(attempt: () => Promise<Result<T>>): Promise<Result<T>> {
  let result = await attempt()
  for (let n = 1; n < ATTEMPTS && !result.ok && result.error.code === 'stale_position'; n++) result = await attempt()
  return result
}

/**
 * Registra una operación o la deriva a revisión; jamás envía al ledger una propuesta incompleta. Es seguro repetirla
 * tras perder la respuesta.
 */
export async function recordOperation(
  command: RecordOperation,
  { reader, ledger, review }: Ports,
  now: Clock = () => new Date(),
): Promise<Result<OperationOutcome>> {
  const parsed = RecordOperationSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  const operation = parsed.data
  const future = rejectFuture([operation.occurredOn, operation.postedOn], now)
  if (future !== null) return future
  return retryStale(async (): Promise<Result<OperationOutcome>> => {
    const prepared = await prepare(operation, reader)
    if (!prepared.ok) {
      if (prepared.error.code !== 'review_required') return prepared
      // Se guarda lo que pidió la persona; las publicaciones oficiales se vuelven a leer al confirmar.
      const queued = await review.enqueue({ operation, reason: prepared.error.detail ?? 'financial_evidence_missing' })
      return queued.ok ? ok({ state: 'needs_review', review: queued.value }) : queued
    }
    if ('posted' in prepared.value) return ok({ state: 'posted', posted: prepared.value.posted })
    const posted = await ledger.post(prepared.value.request)
    return posted.ok ? ok({ state: 'posted', posted: posted.value }) : posted
  })
}

/** Lee los saldos y construye la solicitud, o devuelve el asiento si la operación ya se registró. No escribe. */
export async function prepare(
  operation: RecordOperation,
  reader: Reader,
): Promise<Result<{ posted: PostedEntry } | { request: PostEntryRequest }>> {
  const basis = await reader.operationBasis({
    accountIds: 'amountOut' in operation ? [operation.fromAccountId, operation.toAccountId] : [operation.accountId],
    quotesOn: operation.occurredOn,
    relatedEntryId: operation.type === 'refund' ? operation.relatedEntryId : null,
  })
  const complete = basis.ok ? withOfficialQuotes(operation, basis.value) : operation
  // Después de leer los saldos: si aún no está registrada, esos saldos tampoco la incluyen. Al revés, una devolución
  // confirmada entre ambas lecturas se contaría a sí misma.
  const { idempotency, occurredOn, postedOn, description, ...intent } = complete
  const recorded = await reader.recorded({ idempotency, occurredOn, postedOn, description, intent })
  // Sin saldos tampoco hay publicaciones oficiales: la intención puede estar incompleta y el conflicto no sería real.
  if (!basis.ok && (!recorded.ok || recorded.value === null)) return basis
  if (!recorded.ok) return recorded
  if (recorded.value !== null) return ok({ posted: recorded.value })
  if (!basis.ok) return basis

  const context = operationContext(basis.value)
  const built = buildOperation(complete, context)
  if (!built.ok) return built
  const request = validatePostRequest({ idempotency, draft: built.value.draft, basis: built.value.basis }, context)
  return request.ok ? ok({ request: request.value }) : request
}

type Classifying = {
  reader: Pick<LedgerReader, 'entryDetail'>
  ledger: Pick<LedgerWriter, 'classify'>
  categories: Parameters<typeof classifyEntry>[1]['categories']
}

/** Clave de un paso que acompaña a un movimiento: repetir el registro completo tampoco duplica ese paso. */
export const derivedKey = (
  { reference, ...key }: IdempotencyKey,
  step: 'categorias' | 'cuotas' | 'credito' | 'ocurrencia',
): IdempotencyKey => ({
  ...key,
  reference: `${reference.slice(0, 180)}:${step}`,
})

export type MovementOutcome =
  | { state: 'needs_review'; review: QueuedReview }
  /** `classification` informa por separado: el movimiento quedó registrado aunque clasificarlo haya fallado. */
  | { state: 'posted'; posted: PostedEntry; classification: Result<PostedEntry> | null }

/** Registra un movimiento y, si se indican, sus categorías. Es seguro repetirlo completo. */
export async function recordMovement(
  { operation, splits }: { operation: RecordOperation; splits: readonly Split[] },
  { reader, ledger, review, categories }: Ports & Classifying,
  now?: Clock,
): Promise<Result<MovementOutcome>> {
  const recorded = await recordOperation(operation, { reader, ledger, review }, now)
  if (!recorded.ok) return recorded
  if (recorded.value.state === 'needs_review') return ok(recorded.value)
  const { posted } = recorded.value
  if (splits.length === 0) return ok({ state: 'posted', posted, classification: null })
  const classification = await classifyEntry(
    { idempotency: derivedKey(operation.idempotency, 'categorias'), entryId: posted.entryId, splits: [...splits] },
    { reader, ledger, categories },
  )
  return ok({ state: 'posted', posted, classification })
}

/**
 * Confirma una revisión con los datos que faltaban. La operación conserva su clave original, así que nunca se registra dos
 * veces. Si todavía falta evidencia devuelve `review_required` con el motivo y la revisión sigue pendiente.
 */
export async function confirmReview(
  { reviewId, operation }: { reviewId: ReviewItem['id']; operation?: RecordOperation },
  { reader, reviews }: { reader: Reader; reviews: Pick<ReviewReader, 'get'> & Pick<ReviewWriter, 'resolve'> },
  now: Clock = () => new Date(),
): Promise<Result<PostedEntry>> {
  const review = await reviews.get(reviewId)
  if (!review.ok) return review
  if (review.value.status === 'dismissed') return fail('already_resolved')
  const { idempotency } = review.value.operation
  const parsed = RecordOperationSchema.safeParse({ ...(operation ?? review.value.operation), idempotency })
  if (!parsed.success) return fail('invalid_input')
  const future = rejectFuture([parsed.data.occurredOn, parsed.data.postedOn], now)
  if (future !== null) return future
  return retryStale(async (): Promise<Result<PostedEntry>> => {
    const prepared = await prepare(parsed.data, reader)
    if (!prepared.ok) return prepared
    if ('posted' in prepared.value) return ok(prepared.value.posted)
    const resolved = await reviews.resolve({ action: 'confirm', reviewId, entry: prepared.value.request })
    if (!resolved.ok) return resolved
    const { outcome, entryId } = resolved.value
    return entryId === null ? fail('unavailable', 'resolve_review') : ok({ outcome, entryId })
  })
}
