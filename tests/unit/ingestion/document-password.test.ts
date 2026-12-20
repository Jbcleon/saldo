import { describe, expect, it, vi } from 'vitest'
import { importDocument, inspectDocument } from '@/application/ingestion/documents'
import { fail, ok } from '@/contracts'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { accountPdf } from '../../../scripts/ingestion/documents'
import { expectOk, idOf } from '../domain/support'

const bytes = accountPdf({
  issuedOn: '2026-01-10',
  account: '0012340099',
  opening: 100000,
  movements: [{ on: '2026-01-06', description: 'Compra Comercio Ficticio', amount: -1000 }],
})
const phrase = 'Documento ficticio de lectura'
const pdf = CATALOG.readers.find((reader) => reader.format === 'pdf')
if (!pdf) throw new Error('Falta el lector PDF')
const reader = pdf

/** Puerto de lectura protegido: comprueba la separación entre credencial efímera y evidencia persistente. */
const catalog = {
  ...CATALOG,
  readers: [
    {
      ...reader,
      read: async (input: Uint8Array, options?: { password?: string }) =>
        options?.password === phrase ? reader.read(input) : fail('document_unreadable', 'pdf:protected'),
    },
  ],
}
const source = { name: 'ficticio.pdf', bytes, institutionId: null }

describe('contraseña efímera de documento', () => {
  it('inspección e importación no devuelven ni persisten la contraseña', async () => {
    const inspected = expectOk(await inspectDocument({ ...source, password: phrase }, catalog))
    expect(inspected.parsed.sections[0]?.movements).toHaveLength(1)
    expect(JSON.stringify(inspected)).not.toContain(phrase)
    const receive = vi.fn(async () =>
      ok({
        batchId: '00000000-0000-4000-8000-000000000099',
        connectionId: '00000000-0000-4000-8000-000000000098',
        outcome: 'created' as const,
        added: 1,
        known: 0,
      }),
    )
    const imported = await importDocument(
      { ...source, password: phrase, accounts: [idOf('bank')] },
      { ...catalog, imports: { receive } },
    )
    expectOk(imported)
    expect(receive).toHaveBeenCalledOnce()
    expect(JSON.stringify(receive.mock.calls)).not.toContain(phrase)
    expect(JSON.stringify(receive.mock.calls)).not.toContain('password')
  })

  it('un rechazo no guarda filas ni devuelve la contraseña introducida', async () => {
    const receive = vi.fn()
    const result = await importDocument(
      { ...source, password: 'Incorrecta ficticia', accounts: [idOf('bank')] },
      { ...catalog, imports: { receive } },
    )
    expect(result).toEqual(fail('document_unreadable', 'pdf:protected'))
    expect(receive).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain('Incorrecta ficticia')
  })

  it('rechaza opciones vacías, excesivas o destinadas a otro formato antes de leer', async () => {
    const read = vi.fn()
    for (const password of ['', 'x'.repeat(257)]) {
      const result = await inspectDocument({ ...source, password }, { ...catalog, readers: [{ ...reader, read }] })
      expect(result).toEqual(fail('invalid_input', 'document_password'))
    }
    const result = await inspectDocument(
      { ...source, password: phrase },
      {
        ...catalog,
        readers: [{ format: 'csv', matches: () => true, read }],
      },
    )
    expect(result).toEqual(fail('invalid_input', 'document_password'))
    expect(read).not.toHaveBeenCalled()
  })
})
