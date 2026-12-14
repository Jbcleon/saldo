import { profileOf } from '@/application/ingestion/adapters'
import type { Catalog } from '@/application/ingestion/documents'
import type { InstitutionProfile } from '@/contracts'
import { INSTITUTIONS } from './institutions'
import { READERS } from './readers'

/** Lo que reciben los casos de uso. */
export const CATALOG: Catalog = { readers: READERS, institutions: INSTITUTIONS }

/** Lo que muestra la interfaz: las instituciones y lo que admite cada una. */
export const INSTITUTION_PROFILES: readonly InstitutionProfile[] = INSTITUTIONS.map(profileOf)
