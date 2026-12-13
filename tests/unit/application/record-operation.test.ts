import { expect, it, vi } from 'vitest'
import { recordOperation } from '@/application/record-operation'
import { fail, type OperationBasis, ok, type PostedEntry, ReviewOperationRequestSchema } from '@/contracts'
import { FINANCIAL_CASES } from '../../cases/financial'
import { entryId } from '../domain/support'

const portsFor = (basis: OperationBasis) => ({
  reader: { operationBasis: vi.fn(async () => ok(basis)) },
  ledger: { post: vi.fn(async () => ok<PostedEntry>({ outcome: 'created', entryId: entryId(20) })) },
  review: {
    enqueue: vi.fn(async (request: unknown) => {
      ReviewOperationRequestSchema.parse(request)
      return ok({ outcome: 'created' as const, reviewId: '00000000-0000-4000-8000-000000000090' })
    }),
  },
})

it.each(FINANCIAL_CASES.filter((c) => c.expected.code === 'review_required'))(
  'deriva a revisión sin asiento: $name',
  async ({ operation, basis }) => {
    const ports = portsFor(basis)
    const result = await recordOperation(operation, ports)
    expect(result).toMatchObject({ ok: true, value: { state: 'needs_review' } })
    expect(ports.ledger.post).not.toHaveBeenCalled()
    expect(ports.review.enqueue).toHaveBeenCalledWith({ operation, reason: expect.any(String) })
  },
)

it('consulta tasas a la fecha del hecho, conserva la idempotencia y solo escribe una propuesta completa', async () => {
  const example = FINANCIAL_CASES[0]
  if (example === undefined) throw new Error('Falta el caso compartido')
  const ports = portsFor(example.basis)
  expect(await recordOperation(example.operation, ports)).toMatchObject({ ok: true, value: { state: 'posted' } })
  expect(ports.reader.operationBasis).toHaveBeenCalledWith({
    accountIds: example.basis.accounts.map((a) => a.accountId),
    quotesOn: example.operation.occurredOn,
    relatedEntryId: null,
  })
  expect(ports.ledger.post).toHaveBeenCalledWith(
    expect.objectContaining({ idempotency: example.operation.idempotency }),
  )
  expect(ports.review.enqueue).not.toHaveBeenCalled()
})

it('un fallo al guardar la revisión se informa y no provoca una escritura alternativa en el ledger', async () => {
  const example = FINANCIAL_CASES.find((c) => c.expected.code === 'review_required')
  if (example === undefined) throw new Error('Falta el caso compartido')
  const ports = portsFor(example.basis)
  const review = { enqueue: vi.fn(async () => fail('unavailable')) }
  expect(await recordOperation(example.operation, { ...ports, review })).toEqual(fail('unavailable'))
  expect(ports.ledger.post).not.toHaveBeenCalled()
})
