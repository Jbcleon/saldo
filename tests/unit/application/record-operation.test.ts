import { describe, expect, it, vi } from 'vitest'
import { recordOperation } from '@/application/record-operation'
import {
  fail,
  money,
  type OperationBasis,
  ok,
  type PostEntryRequest,
  type RecordedQuery,
  ReviewOperationRequestSchema,
} from '@/contracts'
import { FINANCIAL_CASES } from '../../cases/financial'
import { entryId, systemOf } from '../domain/support'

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
