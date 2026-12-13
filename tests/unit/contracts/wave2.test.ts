import { describe, expect, it } from 'vitest'
import {
  AccountDetailSchema,
  LEDGER_RPC,
  money,
  PeriodTotalsSchema,
  ResolveReviewRequestSchema,
  reviewReasonOf,
  SYSTEM_ACCOUNT_ROLES,
} from '@/contracts'

const ID = '00000000-0000-4000-8000-000000000001'
const idempotency = { source: 'manual', connectionId: null, reference: 'r-1' }

describe('apertura posterior y cierre', () => {
  it('distingue un saldo inicial cero de una solicitud incompleta', () => {
    const { request } = LEDGER_RPC.record_opening
    expect(request.safeParse({ idempotency, accountId: ID, opening: null }).success).toBe(true)
    expect(request.safeParse({ idempotency, accountId: ID }).success).toBe(false)
  })

  it('ninguna solicitud acepta un propietario', () => {
    const close = { idempotency, accountId: ID, closedOn: '2026-01-15' }
    expect(LEDGER_RPC.close_account.request.safeParse(close).success).toBe(true)
    expect(LEDGER_RPC.close_account.request.safeParse({ ...close, ownerId: ID }).success).toBe(false)
  })
})

describe('revisiones', () => {
  it('descartar no admite un asiento y confirmar lo exige', () => {
    const dismiss = { action: 'dismiss', reviewId: ID, note: null }
    expect(ResolveReviewRequestSchema.safeParse(dismiss).success).toBe(true)
    expect(ResolveReviewRequestSchema.safeParse({ ...dismiss, entry: {} }).success).toBe(false)
    expect(ResolveReviewRequestSchema.safeParse({ action: 'confirm', reviewId: ID }).success).toBe(false)
  })

  it('reconoce el motivo con o sin detalle, y nunca omite uno desconocido', () => {
    expect(reviewReasonOf('fx_missing USD/CLP')).toBe('fx_missing')
    expect(reviewReasonOf('refund_evidence_missing')).toBe('refund_evidence_missing')
    expect(reviewReasonOf('algo nuevo')).toBe('financial_evidence_missing')
  })
})

describe('lecturas para la aplicación', () => {
  it('un período informa todas las cuentas nominales: una ausente no equivale a cero', () => {
    const { unit, scale } = money('CLP', 0n)
    const system = Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, { unit, scale, minor: '0' }]))
    const period = { from: '2026-01-01', to: '2026-01-31', system, unmeasuredFx: [], unmeasuredUf: [] }
    expect(PeriodTotalsSchema.safeParse(period).success).toBe(true)
    const { uf_gain: _, ...incomplete } = system
    expect(PeriodTotalsSchema.safeParse({ ...period, system: incomplete }).success).toBe(false)
    expect(PeriodTotalsSchema.safeParse({ ...period, to: '2025-12-31' }).success).toBe(false)
  })

  it('la fecha de cierre acompaña al estado', () => {
    const zero = { state: 'known', value: money('CLP', 0n) }
    const account = {
      id: ID,
      name: 'Cuenta sintética',
      institution: null,
      productKind: 'checking',
      unit: 'CLP',
      balance: zero,
      baseBalance: zero,
      baseQuote: null,
      status: 'closed',
      lastPostedOn: null,
    }
    const detail = { account, openedOn: '2026-01-01', closedOn: '2026-01-31', openingKnown: true }
    expect(AccountDetailSchema.safeParse(detail).success).toBe(true)
    expect(AccountDetailSchema.safeParse({ ...detail, closedOn: null }).success).toBe(false)
  })
})
