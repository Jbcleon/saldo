import { z } from 'zod'
import { ReceiveImportRequestSchema } from './ingestion'
import { SLUG } from './institutions'
import { InstantSchema, LabelSchema } from './primitives'

export const DETECTION_KINDS = ['ready', 'unrecognized', 'untrusted', 'document'] as const
export const DetectedImportContentSchema = z
  .strictObject({
    provider: z.string().max(40).regex(SLUG),
    sourceKey: z.string().regex(/^[a-f0-9]{64}$/),
    reference: z.string().min(1).max(1024),
    name: LabelSchema,
    receivedAt: InstantSchema,
    kind: z.enum(DETECTION_KINDS),
    request: ReceiveImportRequestSchema.nullable(),
  })
  .refine((row) => (row.kind === 'ready') === (row.request !== null))
export const DetectedImportSchema = DetectedImportContentSchema.safeExtend({ id: z.uuid() })
export type DetectedImport = z.infer<typeof DetectedImportSchema>
export const DetectionQuerySchema = z.strictObject({ after: z.uuid().nullable(), kind: z.enum(['all', 'ready']) })
export type DetectionQuery = z.infer<typeof DetectionQuerySchema>
export const DetectionPageSchema = z.strictObject({
  records: z.array(DetectedImportSchema).max(20),
  next: z.uuid().nullable(),
  counts: z.strictObject({
    ready: z.number().int().nonnegative(),
    unrecognized: z.number().int().nonnegative(),
    untrusted: z.number().int().nonnegative(),
    document: z.number().int().nonnegative(),
  }),
})
export type DetectionPage = z.infer<typeof DetectionPageSchema>
export const AcknowledgeDetectionSchema = z.strictObject({ detectionId: z.uuid(), batchId: z.uuid() })
export type AcknowledgeDetection = z.infer<typeof AcknowledgeDetectionSchema>
export const AcknowledgedDetectionSchema = z.strictObject({ outcome: z.enum(['created', 'replayed']) })
export type AcknowledgedDetection = z.infer<typeof AcknowledgedDetectionSchema>
export const DETECTION_RPC = {
  read_detections: { request: DetectionQuerySchema, response: DetectionPageSchema },
  acknowledge_detection: { request: AcknowledgeDetectionSchema, response: AcknowledgedDetectionSchema },
} as const
