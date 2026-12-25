import { createHash } from 'node:crypto'
import type { ReadyPurchase } from '@/application/ingestion/batch-review'

/** Identifica lo que se mostró. La acción vuelve a calcular la operación desde el registro, no desde el formulario. */
export function reviewKey(purchase: ReadyPurchase): string {
  return createHash('sha256').update(JSON.stringify(purchase)).digest('hex')
}
