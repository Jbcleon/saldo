import { type AccountSummary, type PlanningBasis, PRODUCT_CLASS } from '@/contracts'
import type { Covered } from './view'

/** Gastos recurrentes vigentes y deudas abiertas: lo que una meta puede estar juntando para pagar. */
export const obligationsOf = (basis: PlanningBasis, accounts: readonly AccountSummary[]): Covered[] => [
  ...basis.recurrences.flatMap(({ id, versions }) => {
    const current = versions.at(-1)
    return current?.kind === 'expense' ? [{ value: `recurrence:${id}`, label: current.description }] : []
  }),
  ...accounts
    .filter(({ status, productKind }) => status === 'open' && PRODUCT_CLASS[productKind] === 'liability')
    .map(({ id, name }) => ({ value: `debt:${id}`, label: name })),
]
