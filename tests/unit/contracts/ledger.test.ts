import { describe, expect, it } from 'vitest'
import {
  IdempotencyKeySchema,
  JournalDraftSchema,
  LEDGER_RPC,
  MeasuredMoneySchema,
  money,
  OpenAccountSchema,
} from '@/contracts'
import { buildOperation } from '@/domain/ledger'
import { ACCOUNTS, INVALID_DRAFTS, VALID_DRAFTS } from '../../cases/journal'
import { contextOf, expectOk, single } from '../domain/support'

const bookTotal = (draft: (typeof VALID_DRAFTS)[string]) =>
  draft.postings.reduce((sum, posting) => sum + BigInt(posting.bookAmount.minor), 0n)

describe('casos dorados', () => {
  it.each(Object.entries(VALID_DRAFTS))('%s: forma válida y suma cero', (_, draft) => {
    expect(JournalDraftSchema.parse(JSON.parse(JSON.stringify(draft)))).toEqual(draft)
    expect(bookTotal(draft)).toBe(0n)
  })

  // La forma es correcta a propósito: rechazarlos es tarea del dominio y de la base.
  it.each(Object.entries(INVALID_DRAFTS))('%s: solo lo detectan las invariantes', (_, { draft, code }) => {
    expect(JournalDraftSchema.safeParse(draft).success).toBe(true)
    expect(bookTotal(draft) !== 0n).toBe(code === 'unbalanced')
  })
})

describe('frontera de comandos', () => {
  const key = { source: 'manual', connectionId: null, reference: 'r-1' }
  const draft = expectOk(buildOperation(single('expense', 'bank', 15990n), contextOf())).draft

  it('no acepta propietario, identificadores ni saldos del cliente', () => {
    const { request } = LEDGER_RPC.post_journal_entry
    const body = { idempotency: key, draft, basis: { positions: [], refunded: null } }
    expect(request.safeParse(body).success).toBe(true)
    expect(request.safeParse({ ...body, ownerId: 'x' }).success).toBe(false)
    expect(request.safeParse({ ...body, draft: { ...draft, id: 'x' } }).success).toBe(false)
    expect(request.safeParse({ ...body, draft: { ...draft, kind: 'reversal' } }).success).toBe(false)
  })

  it('exige declarar los saldos usados y, solo en devoluciones, lo ya devuelto', () => {
    const { request } = LEDGER_RPC.post_journal_entry
    const position = { accountId: ACCOUNTS.dollars.id, version: 3 }
    const zero = money('CLP', 0n)
    const refunded = { amount: zero, book: zero, otherBook: zero }
    const accepts = (kind: string, basis?: unknown) =>
      request.safeParse({
        idempotency: key,
        draft: {
          ...draft,
          kind,
          relatedEntryId: kind === 'refund' ? '00000000-0000-4000-8000-000000000099' : null,
          intent:
            kind === 'refund'
              ? {
                  ...draft.intent,
                  type: 'refund',
                  relatedEntryId: '00000000-0000-4000-8000-000000000099',
                  historicalPortion: { amount: money('CLP', 1n), reference: 'Evidencia sintética' },
                }
              : draft.intent,
        },
        basis,
      }).success
    expect(accepts('expense')).toBe(false)
    expect(accepts('expense', { positions: [position], refunded: null })).toBe(true)
    expect(accepts('expense', { positions: [position, position], refunded: null })).toBe(false)
    expect(accepts('expense', { positions: [{ ...position, version: -1 }], refunded: null })).toBe(false)
    expect(accepts('expense', { positions: [], refunded })).toBe(false)
    expect(accepts('refund', { positions: [], refunded })).toBe(true)
    expect(accepts('refund', { positions: [], refunded: null })).toBe(false)
  })

  it('clasifica aparte del asiento', () => {
    const { request } = LEDGER_RPC.classify_entry
    const split = (n: number, unit: 'CLP' | 'USD' = 'CLP') => ({
      categoryId: `00000000-0000-4000-8000-00000000010${n}`,
      amount: money(unit, 5_000n),
    })
    const body = { idempotency: key, entryId: '00000000-0000-4000-8000-000000000099' }
    expect(JournalDraftSchema.safeParse({ ...draft, categoryId: split(1).categoryId }).success).toBe(false)
    expect(request.safeParse({ ...body, splits: [] }).success).toBe(true)
    expect(request.safeParse({ ...body, splits: [split(1), split(2)] }).success).toBe(true)
    expect(request.safeParse({ ...body, splits: [split(1), split(1)] }).success).toBe(false)
    expect(request.safeParse({ ...body, splits: [split(1), split(2, 'USD')] }).success).toBe(false)
    expect(request.safeParse({ ...body, splits: [split(1)], postings: draft?.postings }).success).toBe(false)
  })

  it('exige la conexión en toda fuente que no sea manual', () => {
    expect(IdempotencyKeySchema.safeParse(key).success).toBe(true)
    expect(IdempotencyKeySchema.safeParse({ ...key, source: 'email' }).success).toBe(false)
  })

  it('distingue un saldo inicial desconocido de cero y exige la moneda de la cuenta', () => {
    const open = {
      idempotency: key,
      name: 'Cuenta sintética',
      institution: null,
      productKind: 'checking',
      unit: 'CLP',
      openedOn: '2026-01-01',
      openingBalance: null,
      fxQuotes: [],
    }
    expect(OpenAccountSchema.safeParse(open).success).toBe(true)
    const usd = { unit: 'USD', scale: 2, minor: '0' }
    expect(OpenAccountSchema.safeParse({ ...open, openingBalance: usd }).success).toBe(false)
  })

  it('un importe sin cobertura no lleva valor', () => {
    const value = { unit: 'CLP', scale: 0, minor: '0' }
    expect(MeasuredMoneySchema.safeParse({ state: 'unknown', reasons: ['fx_missing'] }).success).toBe(true)
    expect(MeasuredMoneySchema.safeParse({ state: 'unknown', reasons: ['fx_missing'], value }).success).toBe(false)
    expect(MeasuredMoneySchema.safeParse({ state: 'estimated', reasons: [], value }).success).toBe(false)
  })
})
