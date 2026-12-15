import type {
  FormatEvidence,
  ImportNotice,
  ImportProposal,
  ImportRecordDetail,
  MovementNature,
  SourceMovement,
} from '@/contracts'

export const EVIDENCE_LABEL: Record<FormatEvidence, string> = {
  standard: 'Sigue una norma pública',
  issuer: 'Formato publicado por la institución',
  third_party: 'Descrito por terceros: sin comprobar con un documento real',
  synthetic: 'Supuesto: solo para probar',
}

export const NOTICE_LABEL: Record<ImportNotice['code'], string> = {
  row_unreadable: 'Una fila no se pudo leer',
  balance_mismatch: 'Los movimientos no explican la diferencia entre los saldos',
  totals_missing: 'No trae con qué comprobar que esté completo',
  section_unsupported: 'Hay una sección que todavía no se lee',
}

export const NATURE_LABEL: Record<MovementNature, string> = {
  purchase: 'Compra',
  withdrawal: 'Giro',
  transfer: 'Transferencia',
  card_payment: 'Pago de tarjeta',
  loan_payment: 'Pago de crédito',
  deposit: 'Abono',
  refund: 'Devolución',
  fee: 'Comisión',
  interest: 'Interés',
  tax: 'Impuesto',
  other: 'Movimiento',
}

export const BLOCKER_LABEL: Record<ImportProposal['blockers'][number], string> = {
  account_missing: 'Falta decir de qué cuenta es.',
  account_closed: 'Su cuenta está cerrada.',
  before_opening: 'Es anterior al saldo inicial, que ya lo incluye: registrarlo lo contaría dos veces.',
  installment_total_missing: 'Es una cuota y el documento no dice el total de la compra: escríbelo.',
  operation_unsupported: 'Saldo todavía no registra esta operación. Puedes vincularlo o descartarlo.',
}

export const SIGNAL_LABEL = { date: 'fecha', description: 'descripción', installments: 'cuotas' } as const

export const STATE_LABEL: Record<ImportRecordDetail['record']['state'], string> = {
  pending: 'Por confirmar',
  confirmed: 'Importado',
  linked: 'Conciliado',
  dismissed: 'Descartado',
}

/** El importe con el signo que tiene para la cuenta. */
export const signed = ({ amount, direction }: Pick<SourceMovement, 'amount' | 'direction'>) =>
  direction === 'out' ? { ...amount, minor: `-${amount.minor}` } : amount
