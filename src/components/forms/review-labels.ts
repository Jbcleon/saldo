import type { RecordOperation, ReviewReason } from '@/contracts'

export const REVIEW_TYPE_LABEL: Record<RecordOperation['type'], string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  own_transfer: 'Transferencia',
  debt_payment: 'Pago de deuda',
  refund: 'Devolución',
}

export const REVIEW_LABEL: Record<ReviewReason, string> = {
  fx_missing: 'Falta un tipo de cambio para esa fecha.',
  future_quote: 'La única cotización disponible es posterior a la fecha.',
  quote_date: 'La cotización no es de la fecha de la operación.',
  publication_gap: 'No hay publicación oficial para ese día.',
  official_quote_unverified: 'No se pudo verificar la cotización oficial.',
  official_source_required: 'Se necesita una cotización de fuente oficial.',
  official_uf_required: 'Falta el valor oficial de la UF para esa fecha.',
  official_uf_cross_quote_required: 'Faltan el valor de la UF y el tipo de cambio para cruzarlos.',
  uf_date: 'La fecha de la UF no coincide con la operación.',
  uf_settlement_difference: 'Los pesos pagados no coinciden con las UF abonadas.',
  refund_evidence_missing: 'Falta saber qué parte de la compra se devolvió.',
  refund_settlement_difference: 'Lo recibido no coincide con la parte devuelta.',
  legacy_refund_allocation: 'Hay devoluciones antiguas que impiden calcular esta.',
  carryover_cost_unknown: 'No se conoce el costo del saldo de origen.',
  recorded_position_missing: 'Falta el saldo registrado de una cuenta.',
  financial_evidence_missing: 'Faltan datos para confirmarlo.',
}
