import { describe, expect, it } from 'vitest'
import type { AccountRef, JournalDraft, Posting, SystemAccountRole, UnitCode } from '@/contracts'
import { money } from '@/contracts'
import { validateDraftStructure as validateDraft } from '@/domain/ledger'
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
      'una apertura registrada como ingreso',
      'invalid_input',
      draft('opening', posting(ref('bank'), 'CLP', 100n), system('income', -100n)),
    ],
    [
      'un valor contable distinto en la misma unidad',
      'fx_mismatch',
      draft('expense', posting(ref('bank'), 'CLP', -100n, -90n), system('expense', 90n)),
    ],
  ])('rechaza %s', (_, code, invalid) => {
    expect(codeOf(validateDraft(invalid, unitOf))).toBe(code)
  })
})
