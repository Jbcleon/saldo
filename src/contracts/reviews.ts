import { z } from 'zod'
import { PostEntryRequestSchema, RecordOperationSchema } from './commands'
import { EntryIdSchema, InstantSchema, LabelSchema } from './primitives'

/** Cola de revisión separada del ledger confirmado. Ownership e idempotencia se resuelven en la sesión del adaptador. */
export const ReviewOperationRequestSchema = z.strictObject({
  operation: RecordOperationSchema,
  reason: LabelSchema,
})
export type ReviewOperationRequest = z.infer<typeof ReviewOperationRequestSchema>
export const QueuedReviewSchema = z.strictObject({
  outcome: z.enum(['created', 'replayed']),
  reviewId: z.uuid(),
})
export type QueuedReview = z.infer<typeof QueuedReviewSchema>

/** Motivos con los que el motor deriva una operación. Se guardan como texto, a veces con un detalle después de un espacio. */
export const REVIEW_REASONS = [
  'fx_missing',
  'future_quote',
  'quote_date',
  'publication_gap',
  'official_quote_unverified',
  'official_source_required',
  'official_uf_required',
  'official_uf_cross_quote_required',
  'uf_date',
  'uf_settlement_difference',
  'refund_evidence_missing',
  'refund_settlement_difference',
  'legacy_refund_allocation',
  'carryover_cost_unknown',
  'recorded_position_missing',
  'financial_evidence_missing',
] as const
export type ReviewReason = (typeof REVIEW_REASONS)[number]

/** Un motivo que no está en la lista se informa como falta de evidencia, nunca se omite. */
export const reviewReasonOf = (text: string): ReviewReason =>
  REVIEW_REASONS.find((reason) => reason === text.split(' ')[0]) ?? 'financial_evidence_missing'

export const ReviewItemSchema = z.strictObject({
  id: z.uuid(),
  /** Tal como se envió, con su clave de idempotencia original. */
  operation: RecordOperationSchema,
  reason: LabelSchema,
  /** `confirmed` también si un comando posterior registró la operación con la misma clave. */
  status: z.enum(['pending', 'confirmed', 'dismissed']),
  accountName: LabelSchema,
  /** Destino de una transferencia o un pago. */
  counterAccountName: LabelSchema.nullable(),
  recordedAt: InstantSchema,
})
export type ReviewItem = z.infer<typeof ReviewItemSchema>

/** Solo pendientes, de la más reciente a la más antigua. */
export const ReviewQuerySchema = z.strictObject({
  cursor: z.string().max(200).nullable(),
  limit: z.number().int().min(1).max(100),
})
export type ReviewQuery = z.infer<typeof ReviewQuerySchema>

export const ReviewPageSchema = z.strictObject({
  items: z.array(ReviewItemSchema),
  nextCursor: z.string().max(200).nullable(),
})
export type ReviewPage = z.infer<typeof ReviewPageSchema>

/**
 * Cierra una revisión. La propia revisión identifica el reintento:
 *
 * - `dismiss` no escribe en el ledger. Repetirlo devuelve `replayed`; si ya se confirmó, falla con `already_resolved`.
 * - `confirm` registra la operación, completada o corregida, en la misma transacción y con las reglas de
 *   `post_journal_entry`. `entry.idempotency` debe ser la clave original de la revisión; otra falla con `invalid_input`.
 *   Repetir el mismo contenido devuelve el asiento original y otro contenido falla con `idempotency_conflict`. Si la
 *   revisión se descartó, falla con `already_resolved`.
 */
export const ResolveReviewRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('dismiss'), reviewId: z.uuid(), note: LabelSchema.nullable() }),
  z.strictObject({ action: z.literal('confirm'), reviewId: z.uuid(), entry: PostEntryRequestSchema }),
])
export type ResolveReviewRequest = z.infer<typeof ResolveReviewRequestSchema>

export const ResolvedReviewSchema = z.strictObject({
  outcome: z.enum(['created', 'replayed']),
  reviewId: z.uuid(),
  /** Asiento confirmado; `null` si se descartó. */
  entryId: EntryIdSchema.nullable(),
})
export type ResolvedReview = z.infer<typeof ResolvedReviewSchema>

export const REVIEW_RPC = {
  enqueue_review: { request: ReviewOperationRequestSchema, response: QueuedReviewSchema },
  resolve_review: { request: ResolveReviewRequestSchema, response: ResolvedReviewSchema },
} as const
