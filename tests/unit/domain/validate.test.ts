import { describe, expect, it } from 'vitest'
import type { AccountRef, JournalDraft, Posting, SystemAccountRole, UnitCode } from '@/contracts'
import { money } from '@/contracts'
import { validateDraft } from '@/domain/ledger'
import { INVALID_DRAFTS, VALID_DRAFTS } from '../../cases/journal'
import { type AccountKey, codeOf, idOf, quote, unitOf } from './support'

const ref = (key: AccountKey): AccountRef => ({ kind: 'account', id: idOf(key) })
const posting = (account: AccountRef, unit: UnitCode, minor: bigint, book = minor, rate?: string): Posting => ({
  account,
  amount: money(unit, minor),
  bookAmount: money('CLP', book),
  fx: rate === undefined ? null : quote(unit, rate),
})
const system = (role: SystemAccountRole, minor: bigint) => posting({ kind: 'system', role }, 'CLP', minor)
const draft = (kind: JournalDraft['kind'], ...postings: Posting[]): JournalDraft => ({
  kind,
  occurredOn: '2026-01-15',
  postedOn: '2026-01-16',
  description: 'Caso sintético',
  bookUnit: 'CLP',
  postings,
  relatedEntryId: null,
})

describe('casos compartidos con SQL', () => {
  it.each(Object.entries(VALID_DRAFTS))('acepta: %s', (_, valid) => {
    expect(validateDraft(valid, unitOf)).toEqual({ ok: true, value: valid })
  })
  it.each(Object.entries(INVALID_DRAFTS))('rechaza: %s', (_, { draft: invalid, code }) => {
    expect(codeOf(validateDraft(invalid, unitOf))).toBe(code)
  })
})

describe('invariantes adicionales del motor', () => {
  const dollars = posting(ref('dollars'), 'USD', -1_000n, -8_500n, '850')
  const cost = posting(ref('dollars'), 'USD', 0n, -500n)
  const unknown = { kind: 'account', id: '00000000-0000-4000-8000-0000000000ff' } as AccountRef

  it.each<[string, string, JournalDraft]>([
    ['una sola partida', 'invalid_input', draft('expense', posting(ref('bank'), 'CLP', 0n))],
    ['una cuenta ajena', 'not_found', draft('expense', posting(unknown, 'CLP', -100n), system('expense', 100n))],
    [
      'la cuenta por crear fuera de una apertura',
      'invalid_input',
      draft('income', posting({ kind: 'opening' }, 'CLP', 100n), system('income', -100n)),
    ],
    [
      'un gasto dentro de un pago de deuda',
      'invalid_input',
      draft('debt_payment', posting(ref('bank'), 'CLP', -100n), system('expense', 100n)),
    ],
    [
      'un ingreso dentro de una transferencia propia',
      'invalid_input',
      draft('own_transfer', posting(ref('bank'), 'CLP', 100n), system('income', -100n)),
    ],
    [
      'una apertura registrada como ingreso',
      'invalid_input',
      draft('opening', posting(ref('bank'), 'CLP', 100n), system('income', -100n)),
    ],
    [
      'un valor contable distinto en la misma unidad',
      'fx_mismatch',
      draft('expense', posting(ref('bank'), 'CLP', -100n, -90n), system('expense', 90n)),
    ],
    [
      'una pérdida de cambio sin moneda extranjera',
      'fx_mismatch',
      draft(
        'own_transfer',
        posting(ref('bank'), 'CLP', -100n),
        posting(ref('savings'), 'CLP', 90n),
        system('fx_loss', 10n),
      ),
    ],
    [
      'un gasto rebajado con una pérdida de cambio',
      'fx_mismatch',
      draft('expense', dollars, system('expense', 8_000n), system('fx_loss', 500n)),
    ],
    [
      'un ajuste con contrapartida parcial',
      'fx_mismatch',
      draft('expense', dollars, cost, system('expense', 8_600n), system('fx_loss', 400n)),
    ],
    [
      'una pérdida registrada como ganancia',
      'fx_mismatch',
      draft('expense', dollars, cost, system('expense', 8_500n), system('fx_gain', 500n)),
    ],
    [
      'una diferencia no realizada contabilizada sin movimiento',
      'fx_mismatch',
      draft('debt_payment', cost, system('fx_loss', 500n)),
    ],
  ])('rechaza %s', (_, code, invalid) => {
    expect(codeOf(validateDraft(invalid, unitOf))).toBe(code)
  })
})
