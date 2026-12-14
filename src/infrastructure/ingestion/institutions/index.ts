import type { Institution } from '@/application/ingestion/adapters'
import { bancoDeChile } from './banco-de-chile'

/** Las instituciones disponibles. Es el único lugar donde se registra una. */
export const INSTITUTIONS: readonly Institution[] = [bancoDeChile]
