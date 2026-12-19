import { z } from 'zod'
import { UNIT_CODES } from './units'

export const SpaceSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('uninitialized') }),
  z.strictObject({
    state: z.literal('ready'),
    baseUnit: z.enum(UNIT_CODES),
    timezone: z.literal('America/Santiago'),
    mfaRequired: z.boolean(),
  }),
])
export type Space = z.infer<typeof SpaceSchema>
