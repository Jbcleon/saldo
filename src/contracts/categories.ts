import { z } from 'zod'
import { CategoryIdSchema, LabelSchema } from './primitives'

/**
 * Clasificación del usuario, independiente de las cuentas contables. Dos niveles: una subcategoría apunta a una categoría
 * raíz. No se borra ni cambia de padre; una archivada conserva sus clasificaciones y no admite otras nuevas.
 */
export const CategorySchema = z.strictObject({
  id: CategoryIdSchema,
  parentId: CategoryIdSchema.nullable(),
  name: LabelSchema,
  archived: z.boolean(),
})
export type Category = z.infer<typeof CategorySchema>

/** Falla con `duplicated_name` si el nombre ya existe en ese nivel y con `invalid_input` si el padre no es una raíz activa. */
export const CreateCategoryRequestSchema = z.strictObject({ parentId: CategoryIdSchema.nullable(), name: LabelSchema })
export type CreateCategoryRequest = z.infer<typeof CreateCategoryRequestSchema>

export const RenameCategoryRequestSchema = z.strictObject({ categoryId: CategoryIdSchema, name: LabelSchema })
export type RenameCategoryRequest = z.infer<typeof RenameCategoryRequestSchema>

/** Archivar una raíz con subcategorías activas, o reactivar una subcategoría de una archivada, falla con `invalid_input`. */
export const ArchiveCategoryRequestSchema = z.strictObject({ categoryId: CategoryIdSchema, archived: z.boolean() })
export type ArchiveCategoryRequest = z.infer<typeof ArchiveCategoryRequestSchema>

/** Cada una devuelve la categoría resultante. Renombrar y archivar se pueden repetir sin efecto. */
export const CATEGORY_RPC = {
  create_category: { request: CreateCategoryRequestSchema, response: CategorySchema },
  rename_category: { request: RenameCategoryRequestSchema, response: CategorySchema },
  archive_category: { request: ArchiveCategoryRequestSchema, response: CategorySchema },
} as const
