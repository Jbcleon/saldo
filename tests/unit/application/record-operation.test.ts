import { describe, expect, it, vi } from 'vitest'
import { withEffectiveRate, withOfficialQuotes } from '@/application/quotes'
import { confirmReview, recordMovement, recordOperation } from '@/application/record-operation'
import {
  CategoryIdSchema,
  type FxQuote,
  fail,
  money,
  type OperationBasis,
  ok,
  type PostEntryRequest,
  type RecordedQuery,
  type RecordOperation,
  type ResolveReviewRequest,
  type ReviewItem,
  ReviewOperationRequestSchema,
} from '@/contracts'
import { FINANCIAL_CASES } from '../../cases/financial'
import { confirm, entryId, expectOk, quote, refundOf, single, systemOf, transfer } from '../domain/support'

/** Ledger mínimo: aplica la idempotencia del contrato y delega las lecturas en la prueba. */
function ledgerWith(basisOf: (posted: PostEntryRequest[]) => OperationBasis) {
  const posted: PostEntryRequest[] = []
  const print = (q: RecordedQuery | (PostEntryRequest['draft'] & Pick<RecordedQuery, 'idempotency'>)) =>
    JSON.stringify([q.intent, q.occurredOn, q.postedOn, q.description])
  const find = (query: Parameters<typeof print>[0]) => {
    const index = posted.findIndex((p) => JSON.stringify(p.idempotency) === JSON.stringify(query.idempotency))
    const found = posted[index]
    if (found === undefined) return ok(null)
    if (print({ ...found.draft, idempotency: found.idempotency }) !== print(query)) return fail('idempotency_conflict')
    return ok({ outcome: 'replayed' as const, entryId: entryId(20 + index) })
  }
  return {
    posted,
    reader: {
      operationBasis: vi.fn(async () => ok(basisOf(posted))),
      recorded: vi.fn(async (query: RecordedQuery) => find(query)),
    },
    ledger: {
      post: vi.fn(async (request: PostEntryRequest) => {
        const known = find({ ...request.draft, idempotency: request.idempotency })
        if (!known.ok) return known
        if (known.value !== null) return ok(known.value)
        posted.push(request)
        return ok({ outcome: 'created' as const, entryId: entryId(19 + posted.length) })
      }),
    },
    review: {
      enqueue: vi.fn(async (request: unknown) => {
        ReviewOperationRequestSchema.parse(request)
        return ok({ outcome: 'created' as const, reviewId: '00000000-0000-4000-8000-000000000090' })
      }),
    },
  }
}

const caseNamed = (name: string) => {
  const found = FINANCIAL_CASES.find((c) => c.name === name)
  if (found === undefined) throw new Error(`falta el caso compartido: ${name}`)
  return found
}
const purchase = caseNamed('compra con débito')
const unsupported = caseNamed('devolución sin evidencia de la porción original')

describe('registrar una operación', () => {
  it.each(FINANCIAL_CASES.filter((c) => c.expected.code === 'review_required'))(
    'deriva a revisión sin asiento: $name',
    async ({ operation, basis }) => {
      const ports = ledgerWith(() => basis)
      expect(await recordOperation(operation, ports)).toMatchObject({ ok: true, value: { state: 'needs_review' } })
      expect(ports.ledger.post).not.toHaveBeenCalled()
      expect(ports.review.enqueue).toHaveBeenCalledWith({ operation, reason: expect.any(String) })
    },
  )

  it('consulta tasas a la fecha del hecho y solo escribe una propuesta completa', async () => {
    const ports = ledgerWith(() => purchase.basis)
    const { operation, basis } = purchase
    expect(await recordOperation(operation, ports)).toMatchObject({
      ok: true,
      value: { state: 'posted', posted: { outcome: 'created' } },
    })
    expect(ports.reader.operationBasis).toHaveBeenCalledWith({
      accountIds: basis.accounts.map((a) => a.accountId),
      quotesOn: operation.occurredOn,
      relatedEntryId: null,
    })
    expect(ports.posted).toMatchObject([{ idempotency: operation.idempotency }])
    expect(ports.review.enqueue).not.toHaveBeenCalled()
  })

  it('un fallo al guardar la revisión se informa y no provoca una escritura alternativa', async () => {
    const ports = ledgerWith(() => unsupported.basis)
    const review = { enqueue: vi.fn(async () => fail('unavailable')) }
    expect(await recordOperation(unsupported.operation, { ...ports, review })).toEqual(fail('unavailable'))
    expect(ports.ledger.post).not.toHaveBeenCalled()
  })

  it('un comando mal formado no llega a ningún puerto', async () => {
    const ports = ledgerWith(() => purchase.basis)
    expect(await recordOperation({ ...purchase.operation, ownerId: 'x' } as never, ports)).toEqual(
      fail('invalid_input'),
    )
    expect(ports.reader.operationBasis).not.toHaveBeenCalled()
  })
})

describe('reintento tras perder la respuesta', () => {
  it('una devolución total ya registrada no se cuenta a sí misma', async () => {
    const settled = caseNamed('devolución total liquidada por 80000')
    const refundOf = settled.basis.refundOf
    if (refundOf === null) throw new Error('falta el gasto original')
    const ports = ledgerWith((posted) => ({
      ...settled.basis,
      refundOf: {
        ...refundOf,
        refunded: {
          ...refundOf.refunded,
          amount: money('USD', posted.length > 0 ? 10_000n : 0n),
          book: money('CLP', -posted.reduce((sum, p) => sum + systemOf(p.draft.postings, 'expense'), 0n)),
        },
      },
    }))
    const first = await recordOperation(settled.operation, ports)
    expect(first).toMatchObject({ ok: true, value: { posted: { outcome: 'created' } } })
    const again = await recordOperation(settled.operation, ports)
    expect(again).toMatchObject({ ok: true, value: { state: 'posted', posted: { outcome: 'replayed' } } })
    expect(ports.posted).toHaveLength(1)
    expect(ports.review.enqueue).not.toHaveBeenCalled()
  })

  it('una salida recalculada con otro costo devuelve el asiento original', async () => {
    const spending = caseNamed('pérdida de cambio realizada al gastar dólares')
    const ports = ledgerWith((posted) => (posted.length === 0 ? spending.basis : caseNamed('compra en dólares').basis))
    await recordOperation(spending.operation, ports)
    expect(await recordOperation(spending.operation, ports)).toMatchObject({
      ok: true,
      value: { posted: { outcome: 'replayed', entryId: entryId(20) } },
    })
    expect(ports.ledger.post).toHaveBeenCalledTimes(1)
  })

  it('la respuesta registrada vale aunque ya no se puedan leer los saldos', async () => {
    const ports = ledgerWith(() => purchase.basis)
    await recordOperation(purchase.operation, ports)
    const reader = { ...ports.reader, operationBasis: vi.fn(async () => fail('unavailable')) }
    expect(await recordOperation(purchase.operation, { ...ports, reader })).toMatchObject({
      ok: true,
      value: { posted: { outcome: 'replayed' } },
    })
    const other = { ...purchase.operation, idempotency: { ...purchase.operation.idempotency, reference: 'otra' } }
    expect(await recordOperation(other, { ...ports, reader })).toEqual(fail('unavailable'))
  })

  it('la misma clave con otro contenido es un conflicto, no una repetición ni una revisión', async () => {
    const ports = ledgerWith(() => purchase.basis)
    await recordOperation(purchase.operation, ports)
    const changed = { ...purchase.operation, description: 'Otro hecho' }
    expect(await recordOperation(changed, ports)).toEqual(fail('idempotency_conflict'))
    expect(ports.posted).toHaveLength(1)
  })

  it('pregunta por la clave después de leer los saldos', async () => {
    const ports = ledgerWith(() => purchase.basis)
    await recordOperation(purchase.operation, ports)
    const [read] = ports.reader.operationBasis.mock.invocationCallOrder
    const [asked] = ports.reader.recorded.mock.invocationCallOrder
    expect(read).toBeLessThan(asked ?? 0)
  })
})

describe('saldos modificados por otra operación', () => {
  const contested = (failures: number) => {
    const ports = ledgerWith(() => purchase.basis)
    let left = failures
    const post = vi.fn(async (request: PostEntryRequest) =>
      left-- > 0 ? fail('stale_position') : ports.ledger.post(request),
    )
    return { ...ports, ledger: { post } }
  }

  it('relee y recalcula con la misma clave', async () => {
    const ports = contested(2)
    expect(await recordOperation(purchase.operation, ports)).toMatchObject({ ok: true, value: { state: 'posted' } })
    expect(ports.reader.operationBasis).toHaveBeenCalledTimes(3)
    expect(new Set(ports.ledger.post.mock.calls.map(([r]) => JSON.stringify(r.idempotency))).size).toBe(1)
  })

  it('informa el conflicto si persiste, sin insistir indefinidamente', async () => {
    const ports = contested(Number.POSITIVE_INFINITY)
    expect(await recordOperation(purchase.operation, ports)).toEqual(fail('stale_position'))
    expect(ports.ledger.post).toHaveBeenCalledTimes(3)
  })
})

describe('cotizaciones oficiales', () => {
  const dollar: FxQuote = {
    ...quote('USD', '910'),
    source: 'official',
    provider: 'bcch_fx',
    reference: 'Dólar observado sintético',
  }
  const spend = single('expense', 'dollars', 10_000n)
  const basis: OperationBasis = { ...caseNamed('compra en dólares').basis, officialQuotes: [dollar, quote('CLF', '1')] }

  it('el servidor las completa: quien registra no tiene que conocerlas', async () => {
    const ports = ledgerWith(() => basis)
    expect(await recordOperation(spend, ports)).toMatchObject({ ok: true, value: { state: 'posted' } })
    expect(ports.posted[0]?.draft.intent.fxQuotes).toEqual([dollar])
    expect(systemOf(ports.posted[0]?.draft.postings ?? [], 'expense')).toBe(91_000n)
    expect(await recordOperation(spend, ports)).toMatchObject({ value: { posted: { outcome: 'replayed' } } })
    expect(ports.posted).toHaveLength(1)
  })

  it('a revisión va lo que pidió la persona', async () => {
    const ports = ledgerWith(() => ({ ...basis, officialQuotes: [] }))
    expect(await recordOperation(spend, ports)).toMatchObject({ value: { state: 'needs_review' } })
    expect(ports.review.enqueue).toHaveBeenCalledWith({ operation: spend, reason: 'fx_missing USD/CLP' })
  })

  it('sin saldos, un reintento informa la caída y no un conflicto falso', async () => {
    const ports = ledgerWith(() => basis)
    await recordOperation(spend, ports)
    const reader = { ...ports.reader, operationBasis: vi.fn(async () => fail('unavailable')) }
    expect(await recordOperation(spend, { ...ports, reader })).toEqual(fail('unavailable'))
  })

  it('no agrega las que no corresponden ni repite una declarada', () => {
    const pesos = single('expense', 'bank', 1n)
    expect(withOfficialQuotes(pesos, basis)).toBe(pesos)
    const declared = { ...spend, fxQuotes: [dollar] }
    expect(withOfficialQuotes(declared, basis)).toBe(declared)
  })

  it('un comprobante fija la tasa de una compra de dólares', async () => {
    const buy = transfer('own_transfer', ['bank', 92_000n], ['dollars', 10_000n])
    const settled = {
      ...basis,
      accounts: caseNamed('ganancia de cambio realizada al vender dólares').basis.accounts,
    }
    const run = async (reference: string | null) => {
      const ports = ledgerWith(() => settled)
      expectOk(await recordOperation(expectOk(withEffectiveRate(buy, 'CLP', reference)), ports))
      return systemOf(ports.posted[0]?.draft.postings ?? [], 'fx_loss')
    }
    expect(await run('Comprobante sintético')).toBe(0n)
    // Sin comprobante prevalece la oficial: 92.000 pagados por 91.000.
    expect(await run(null)).toBe(1_000n)
  })

  it('la tasa efectiva no se deduce en UF, entre monedas extranjeras ni fuera de un traspaso', () => {
    for (const operation of [
      transfer('debt_payment', ['bank', 40_000n], ['mortgage', 10_000n]),
      transfer('own_transfer', ['dollars', 100n], ['euros', 90n]),
      transfer('own_transfer', ['bank', 100n], ['savings', 100n]),
      spend,
    ]) {
      expect(withEffectiveRate(operation, 'CLP', 'Comprobante')).toEqual(fail('invalid_input', 'effective_rate'))
    }
  })
})

it('un hecho futuro no se registra', async () => {
  const ports = ledgerWith(() => purchase.basis)
  const now = () => new Date('2026-01-15T15:00:00Z')
  const { operation } = purchase
  expect(await recordOperation({ ...operation, postedOn: '2026-01-16' }, ports, now)).toEqual(
    fail('invalid_input', 'future_date'),
  )
  expect(await recordOperation({ ...operation, postedOn: '2026-01-15' }, ports, now)).toMatchObject({ ok: true })
})

describe('movimiento con categorías', () => {
  const categoryId = CategoryIdSchema.parse('00000000-0000-4000-a000-000000000001')
  const splits = [{ categoryId, amount: money('CLP', 15_990n) }]
  const portsWith = (classify = vi.fn(async () => ok({ outcome: 'created' as const, entryId: entryId(20) }))) => {
    const ports = ledgerWith(() => purchase.basis)
    const entryDetail = async () => {
      const entry = confirm(ports.posted[0]?.draft as never, 20)
      return ok({ entry, splits: [], refunded: refundOf(entry)?.refunded ?? null, evidence: [] })
    }
    return {
      ...ports,
      reader: { ...ports.reader, entryDetail },
      ledger: { ...ports.ledger, classify },
      categories: { list: async () => ok([{ id: categoryId, parentId: null, name: 'Comida', archived: false }]) },
    }
  }

  it('registra y clasifica con claves estables', async () => {
    const ports = portsWith()
    const { operation } = purchase
    for (let n = 0; n < 2; n++) {
      expect(await recordMovement({ operation, splits }, ports)).toMatchObject({
        ok: true,
        value: { state: 'posted', classification: { ok: true } },
      })
    }
    expect(ports.posted).toHaveLength(1)
    const keys = ports.ledger.classify.mock.calls.map((call) => JSON.stringify((call as unknown[])[0]))
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).not.toContain(JSON.stringify(operation.idempotency))
  })

  it('si falla la clasificación, el movimiento queda registrado y el fallo a la vista', async () => {
    const ports = portsWith(vi.fn(async () => fail('unavailable')) as never)
    expect(await recordMovement({ operation: purchase.operation, splits }, ports)).toMatchObject({
      ok: true,
      value: { state: 'posted', classification: { ok: false, error: { code: 'unavailable' } } },
    })
  })
})

describe('confirmar una revisión', () => {
  const pending = (operation: RecordOperation, status: ReviewItem['status'] = 'pending'): ReviewItem => ({
    id: '00000000-0000-4000-8000-000000000090',
    operation,
    reason: 'fx_missing USD/CLP',
    status,
    accountName: 'Dólares',
    counterAccountName: null,
    recordedAt: '2026-01-16T12:00:00Z',
  })
  const spend = single('expense', 'dollars', 10_000n)
  const basis = caseNamed('compra en dólares').basis
  const setup = (item: ReviewItem) => {
    const ports = ledgerWith(() => basis)
    const resolve = vi.fn(async (request: ResolveReviewRequest) => {
      if (request.action !== 'confirm') throw new Error('debía confirmar')
      const posted = await ports.ledger.post(request.entry)
      return posted.ok ? ok({ ...posted.value, reviewId: request.reviewId }) : posted
    })
    return { ...ports, reviews: { get: vi.fn(async () => ok(item)), resolve } }
  }
  const reviewId = pending(spend).id

  it('con la tasa que faltaba registra una sola vez, con la clave original', async () => {
    const ports = setup(pending(spend))
    const corrected = {
      ...spend,
      idempotency: { ...spend.idempotency, reference: 'otra' },
      fxQuotes: [quote('USD', '905')],
    }
    for (const outcome of ['created', 'replayed']) {
      expect(await confirmReview({ reviewId, operation: corrected }, ports)).toMatchObject({ value: { outcome } })
    }
    expect(ports.posted.map((p) => p.idempotency)).toEqual([spend.idempotency])
  })

  it('si aún falta evidencia sigue pendiente, con el motivo', async () => {
    const ports = setup(pending(spend))
    expect(await confirmReview({ reviewId }, ports)).toEqual(fail('review_required', 'fx_missing USD/CLP'))
    expect(ports.reviews.resolve).not.toHaveBeenCalled()
  })

  it('una revisión descartada no se confirma', async () => {
    const ports = setup(pending(purchase.operation, 'dismissed'))
    expect(await confirmReview({ reviewId }, ports)).toEqual(fail('already_resolved'))
    expect(ports.reader.operationBasis).not.toHaveBeenCalled()
  })
})
