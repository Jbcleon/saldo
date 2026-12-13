import { z } from 'zod'
import { RecordOperationSchema } from './commands'
import { LabelSchema } from './primitives'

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
