import { type ImportBasis, PRODUCT_CLASS, type ProductKind, type SourceMovement } from '@/contracts'

export const KINDS = {
  gasto: { type: 'expense', label: 'Gasto' },
  ingreso: { type: 'income', label: 'Ingreso' },
  transferencia: { type: 'own_transfer', label: 'Transferencia' },
  pago: { type: 'debt_payment', label: 'Pago de deuda' },
  devolucion: { type: 'refund', label: 'Devolución' },
} as const
export type Kind = keyof typeof KINDS

export const isDebt = (productKind: ProductKind) => PRODUCT_CLASS[productKind] === 'liability'

/** Lo que puede ser según el sentido y la cuenta. En una deuda, un cargo es gasto y un abono es pago o devolución. */
export function kindsFor(direction: SourceMovement['direction'], productKind: ProductKind): Kind[] {
  if (isDebt(productKind)) return direction === 'out' ? ['gasto'] : ['pago', 'devolucion']
  return direction === 'out' ? ['gasto', 'transferencia', 'pago'] : ['ingreso', 'transferencia', 'devolucion']
}

export const kindOf = (type: string | null) => (Object.keys(KINDS) as Kind[]).find((kind) => KINDS[kind].type === type)

/** Las otras cuentas que pueden estar al otro lado de una transferencia o de un pago. */
export function otherSides(kind: Kind, direction: SourceMovement['direction'], own: string, basis: ImportBasis) {
  // Quien recibe un pago es una deuda; quien lo hace, o participa en una transferencia, no.
  const wantsDebt = kind === 'pago' && direction === 'out'
  return basis.accounts.filter(
    (account) => account.status === 'open' && account.accountId !== own && isDebt(account.productKind) === wantsDebt,
  )
}
