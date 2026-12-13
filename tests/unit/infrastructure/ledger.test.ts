import { expect, it, vi } from 'vitest'
import { EntryIdSchema, RecordedQuerySchema } from '@/contracts'
import { createLedger, type RpcClient } from '@/infrastructure/db/ledger'

const ID = EntryIdSchema.parse('00000000-0000-4000-8000-000000000001')
const reversal = {
  idempotency: { source: 'manual', connectionId: null, reference: 'r-1' },
  entryId: ID,
  reversedOn: '2026-01-15',
  reason: 'Duplicado',
} as const
const answering = (answer: Awaited<ReturnType<RpcClient['rpc']>>) => ({ rpc: vi.fn(async () => answer) })

it('envía la solicitud validada en el argumento `request`', async () => {
  const client = answering({ data: { outcome: 'created', entryId: ID }, error: null })
  expect(await createLedger(client).reverse(reversal)).toEqual({ ok: true, value: { outcome: 'created', entryId: ID } })
  expect(client.rpc).toHaveBeenCalledWith('reverse_journal_entry', { request: reversal })
})

it('no llama a la base con una solicitud inválida', async () => {
  const client = answering({ data: null, error: null })
  const result = await createLedger(client).reverse({ ...reversal, reversedOn: '15-01-2026' })
  expect(result).toEqual({ ok: false, error: { code: 'invalid_input', detail: 'reversedOn' } })
  expect(client.rpc).not.toHaveBeenCalled()
})

it.each([
  ['stale_position', 'P0001', 'stale_position'],
  ['permission denied for table postings', '42501', 'unauthenticated'],
  ['value "99" is out of range for type bigint', '22003', 'out_of_range'],
  ['invalid input syntax for type uuid: "secreto"', '22P02', 'invalid_input'],
  ['violates foreign key constraint', '23503', 'invalid_input'],
  ['canceling statement due to statement timeout', '57014', 'unavailable'],
])('«%s» → %s, sin filtrar el mensaje', async (message, code, expected) => {
  const result = await createLedger(answering({ data: null, error: { message, code } })).reverse(reversal)
  expect(result).toEqual({ ok: false, error: { code: expected } })
})

it('una respuesta fuera de contrato o una caída de red es `unavailable`', async () => {
  const unexpected = createLedger(answering({ data: { entryId: 7 }, error: null }))
  const offline = createLedger({ rpc: () => Promise.reject(new TypeError('fetch failed')) })
  for (const ledger of [unexpected, offline]) {
    expect(await ledger.reverse(reversal)).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  }
})

it('consulta por clave: lo que no está registrado es `null`, no un error', async () => {
  const query = RecordedQuerySchema.parse({
    idempotency: reversal.idempotency,
    intent: { type: 'expense', accountId: ID, amount: { minor: '100', unit: 'CLP', scale: 0 }, fxQuotes: [] },
    occurredOn: '2026-01-15',
    postedOn: '2026-01-15',
    description: 'Caso sintético',
  })
  expect(await createLedger(answering({ data: null, error: null })).recorded(query)).toEqual({ ok: true, value: null })
})
