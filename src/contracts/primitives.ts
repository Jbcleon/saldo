import { z } from 'zod'

/** El año 0000 no existe en PostgreSQL: ningún contrato temporal lo admite. */
const NOT_YEAR_ZERO = /^(?!0000)/

/** Fecha civil en America/Santiago, `AAAA-MM-DD`. Nunca se deriva de un instante UTC sin zona. */
export const CalendarDateSchema = z.iso.date().regex(NOT_YEAR_ZERO, { message: 'year_zero' })
export type CalendarDate = z.infer<typeof CalendarDateSchema>

/** Instante UTC en ISO 8601, terminado en `Z`. */
export const InstantSchema = z.iso.datetime().regex(NOT_YEAR_ZERO, { message: 'year_zero' })
export type Instant = z.infer<typeof InstantSchema>

export const AccountIdSchema = z.uuid().brand<'AccountId'>()
export type AccountId = z.infer<typeof AccountIdSchema>

export const EntryIdSchema = z.uuid().brand<'EntryId'>()
export type EntryId = z.infer<typeof EntryIdSchema>

export const CategoryIdSchema = z.uuid().brand<'CategoryId'>()
export type CategoryId = z.infer<typeof CategoryIdSchema>

export const LabelSchema = z.string().trim().min(1).max(120)
