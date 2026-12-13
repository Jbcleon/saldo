import type { AccountRef, ErrorCode, FxQuote, JournalDraft, Posting, SystemAccountRole, UnitCode } from '@/contracts'
import { money } from '@/contracts'

/** Casos dorados compartidos entre el motor (TypeScript) y la persistencia (SQL). Los datos son sintéticos. */
export const ACCOUNTS = {
  bank: { id: '00000000-0000-4000-8000-000000000001', unit: 'CLP', productKind: 'checking' },
  savings: { id: '00000000-0000-4000-8000-000000000002', unit: 'CLP', productKind: 'savings' },
  card: { id: '00000000-0000-4000-8000-000000000003', unit: 'CLP', productKind: 'credit_card' },
  euros: { id: '00000000-0000-4000-8000-000000000006', unit: 'EUR', productKind: 'checking' },
  dollars: { id: '00000000-0000-4000-8000-000000000004', unit: 'USD', productKind: 'checking' },
  dollarSavings: { id: '00000000-0000-4000-8000-000000000007', unit: 'USD', productKind: 'savings' },
  mortgage: { id: '00000000-0000-4000-8000-000000000005', unit: 'CLF', productKind: 'mortgage' },
} as const

export const account = (key: keyof typeof ACCOUNTS) => ({ kind: 'account', id: ACCOUNTS[key].id }) as AccountRef
export const system = (role: SystemAccountRole): AccountRef => ({ kind: 'system', role })

const quote = (base: UnitCode, rate: string): FxQuote => ({
  base,
  quote: 'CLP',
  rate,
  date: '2026-01-15',
  source: base === 'CLF' ? 'official' : 'operation',
  reference: base === 'CLF' ? 'Publicación UF sintética' : null,
  ...(base === 'CLF' ? { provider: 'sii_uf' as const } : {}),
})

export const clp = (ref: AccountRef, amount: bigint): Posting => ({
  account: ref,
  amount: money('CLP', amount),
  bookAmount: money('CLP', amount),
  fx: null,
})

export const foreign = (ref: AccountRef, unit: UnitCode, amount: bigint, rate: string, book: bigint): Posting => ({
  account: ref,
  amount: money(unit, amount),
  bookAmount: money('CLP', book),
  fx: quote(unit, rate),
})

/** Ajuste de costo: mueve el valor contable sin cambiar la cantidad original. */
export const carrying = (ref: AccountRef, unit: UnitCode, book: bigint): Posting => ({
  account: ref,
  amount: money(unit, 0n),
  bookAmount: money('CLP', book),
  fx: null,
})

export const draft = (kind: JournalDraft['kind'], postings: Posting[]): JournalDraft => ({
  kind,
  occurredOn: '2026-01-15',
  postedOn: '2026-01-16',
  description: 'Caso sintético',
  bookUnit: 'CLP',
  postings,
  relatedEntryId: null,
})

export const VALID_DRAFTS: Record<string, JournalDraft> = {
  'saldo inicial de una cuenta': draft('opening', [
    clp(account('bank'), 1_000_000n),
    clp(system('opening_balance'), -1_000_000n),
  ]),
  'saldo inicial de una deuda': draft('opening', [
    clp(account('card'), -250_000n),
    clp(system('opening_balance'), 250_000n),
  ]),
  'compra con débito': draft('expense', [clp(account('bank'), -15_990n), clp(system('expense'), 15_990n)]),
  'compra con tarjeta': draft('expense', [clp(account('card'), -15_990n), clp(system('expense'), 15_990n)]),
  'pago de tarjeta, sin repetir el gasto': draft('debt_payment', [
    clp(account('bank'), -100_000n),
    clp(account('card'), 100_000n),
  ]),
  'transferencia propia con comisión': draft('own_transfer', [
    clp(account('bank'), -50_300n),
    clp(account('savings'), 50_000n),
    clp(system('fees'), 300n),
  ]),
  // 10,05 USD × 950,10 = 9.548,505 → 9.549
  'compra en dólares': draft('expense', [
    foreign(account('dollars'), 'USD', -1_005n, '950.10', -9_549n),
    clp(system('expense'), 9_549n),
  ]),
  // Empate exacto: 1,00 USD × 950,50 = 950,50 → 951, la mitad se aleja de cero.
  'empate de redondeo': draft('expense', [
    foreign(account('dollars'), 'USD', -100n, '950.50', -951n),
    clp(system('expense'), 951n),
  ]),
  // 12,3456 UF × 39.000,55 = 481.485,19… → 481.485
  'pago de hipoteca en UF': draft('debt_payment', [
    clp(account('bank'), -481_485n),
    foreign(account('mortgage'), 'CLF', 123_456n, '39000.55', 481_485n),
  ]),
  // 100 USD comprados a 900 y vendidos a 950: entran 95.000, el costo era 90.000.
  'ganancia de cambio realizada al vender dólares': draft('own_transfer', [
    foreign(account('dollars'), 'USD', -10_000n, '950', -95_000n),
    clp(account('bank'), 95_000n),
    carrying(account('dollars'), 'USD', 5_000n),
    clp(system('fx_gain'), -5_000n),
  ]),
  // 10 USD comprados a 900 y gastados a 850: el gasto es 8.500 y la pérdida de 500 va aparte.
  'pérdida de cambio realizada al gastar dólares': draft('expense', [
    foreign(account('dollars'), 'USD', -1_000n, '850', -8_500n),
    clp(system('expense'), 8_500n),
    carrying(account('dollars'), 'USD', -500n),
    clp(system('fx_loss'), 500n),
  ]),
  // 100 USD a 950 = 95.000; 92 EUR a 1.030 = 94.760; la diferencia de 240 es pérdida realizada.
  'transferencia entre dos monedas extranjeras': draft('own_transfer', [
    foreign(account('dollars'), 'USD', -10_000n, '950', -95_000n),
    foreign(account('euros'), 'EUR', 9_200n, '1030', 94_760n),
    clp(system('fx_loss'), 240n),
  ]),
  // El costo promedio era 900. No es una venta: no importa la tasa de mercado ni se realiza una diferencia.
  'transferencia propia en dólares, al costo histórico': draft('own_transfer', [
    { ...foreign(account('dollars'), 'USD', -4_000n, '900', -36_000n), fx: null, valuation: 'carryover' },
    { ...foreign(account('dollarSavings'), 'USD', 4_000n, '900', 36_000n), fx: null, valuation: 'carryover' },
  ]),
  'importe mayor que el entero seguro de JavaScript': draft('income', [
    clp(account('bank'), 9_007_199_254_740_993n),
    clp(system('income'), -9_007_199_254_740_993n),
  ]),
}

/**
 * Asientos que ambos rechazan. `code` es el motivo que informa el motor al revisar la estructura. SQL responde siempre
 * `invalid_input`: reconstruye el asiento desde la intención y le basta saber que no coincide.
 */
export const INVALID_DRAFTS: Record<string, { draft: JournalDraft; code: ErrorCode }> = {
  'no suma cero': {
    code: 'unbalanced',
    draft: draft('expense', [clp(account('bank'), -1_000n), clp(system('expense'), 999n)]),
  },
  'descuadre de una unidad sobre el entero seguro': {
    code: 'unbalanced',
    draft: draft('income', [
      clp(account('bank'), 9_007_199_254_740_993n),
      clp(system('income'), -9_007_199_254_740_992n),
    ]),
  },
  'moneda distinta a la de la cuenta': {
    code: 'unit_mismatch',
    draft: draft('expense', [clp(account('dollars'), -1_000n), clp(system('expense'), 1_000n)]),
  },
  'otra moneda sin tasa': {
    code: 'fx_quote_missing',
    draft: draft('expense', [
      { ...foreign(account('dollars'), 'USD', -1_000n, '950', -9_500n), fx: null },
      clp(system('expense'), 9_500n),
    ]),
  },
  'conversión que no corresponde a la tasa': {
    code: 'fx_mismatch',
    draft: draft('expense', [
      foreign(account('dollars'), 'USD', -1_000n, '950', -9_501n),
      clp(system('expense'), 9_501n),
    ]),
  },
  'ajuste de costo sin diferencia de cambio': {
    code: 'fx_mismatch',
    draft: draft('expense', [carrying(account('dollars'), 'USD', -500n), clp(system('expense'), 500n)]),
  },
  'ajuste de costo sin movimiento de la misma cuenta': {
    code: 'fx_mismatch',
    draft: draft('own_transfer', [carrying(account('dollars'), 'USD', -500n), clp(system('fx_loss'), 500n)]),
  },
  'ajuste de costo con contrapartida parcial': {
    code: 'fx_mismatch',
    draft: draft('expense', [
      foreign(account('dollars'), 'USD', -1_000n, '850', -8_500n),
      carrying(account('dollars'), 'USD', -500n),
      clp(system('expense'), 8_600n),
      clp(system('fx_loss'), 400n),
    ]),
  },
  'pérdida de cambio registrada como ganancia': {
    code: 'fx_mismatch',
    draft: draft('expense', [
      foreign(account('dollars'), 'USD', -1_000n, '850', -8_500n),
      carrying(account('dollars'), 'USD', -500n),
      clp(system('expense'), 8_500n),
      clp(system('fx_gain'), 500n),
    ]),
  },
  'diferencia de cambio sin moneda extranjera': {
    code: 'fx_mismatch',
    draft: draft('own_transfer', [
      clp(account('bank'), -1_000n),
      clp(account('savings'), 900n),
      clp(system('fx_loss'), 100n),
    ]),
  },
  'gasto rebajado con una pérdida de cambio': {
    code: 'fx_mismatch',
    draft: draft('expense', [
      foreign(account('dollars'), 'USD', -1_000n, '850', -8_500n),
      clp(system('expense'), 8_000n),
      clp(system('fx_loss'), 500n),
    ]),
  },
  'redondeo en un pago sin UF': {
    code: 'fx_mismatch',
    draft: draft('debt_payment', [
      clp(account('bank'), -1_001n),
      clp(account('card'), 1_000n),
      clp(system('rounding_loss'), 1n),
    ]),
  },
  'redondeo a favor registrado como pérdida': {
    code: 'fx_mismatch',
    draft: draft('debt_payment', [
      clp(account('bank'), -1_000_000n),
      foreign(account('mortgage'), 'CLF', 256_407n, '39000.55', 1_000_001n),
      clp(system('rounding_loss'), -1n),
    ]),
  },
  'redondeo fuera de un pago de deuda': {
    code: 'invalid_input',
    draft: draft('own_transfer', [
      clp(account('bank'), -1_001n),
      clp(account('savings'), 1_000n),
      clp(system('rounding_loss'), 1n),
    ]),
  },
  'reajuste de UF registrado como redondeo': {
    code: 'fx_mismatch',
    draft: draft('debt_payment', [
      clp(account('bank'), -40_000n),
      foreign(account('mortgage'), 'CLF', 10_000n, '40000', 40_000n),
      carrying(account('mortgage'), 'CLF', -1_000n),
      clp(system('rounding_loss'), 1_000n),
    ]),
  },
  'gasto dentro de un pago de deuda': {
    code: 'invalid_input',
    draft: draft('debt_payment', [clp(account('bank'), -1_000n), clp(system('expense'), 1_000n)]),
  },
  'ingreso dentro de una transferencia propia': {
    code: 'invalid_input',
    draft: draft('own_transfer', [clp(account('bank'), 1_000n), clp(system('income'), -1_000n)]),
  },
}
