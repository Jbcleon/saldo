import type { PlanningStore } from '@/application/ports'

/** La planificación que ofrece la sesión. `null` en la demostración y mientras la base no la implemente. */
export const planningOf = (session: object | null): PlanningStore | null =>
  session && 'planning' in session ? (session.planning as PlanningStore) : null
