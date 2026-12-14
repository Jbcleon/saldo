import type { ProductKind } from '@/contracts'

const LIQUID: ReadonlySet<ProductKind> = new Set(['checking', 'demand', 'cash', 'savings'])

/** Dinero propio disponible de inmediato. El cupo de una tarjeta no es dinero propio. */
export const isLiquidKind = (kind: ProductKind) => LIQUID.has(kind)
