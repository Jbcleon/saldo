import { describe, expect, it, vi } from 'vitest'
import { type HistoryFilters, readHistory, validateFilters } from '@/app/movimientos/historial-outlook/read-history'
import { type DetectedImport, DetectedImportSchema, type DetectionQuery, ok, type SourceMovement } from '@/contracts'

const empty: HistoryFilters = { descripcion: '', desde: '', hasta: '', referencia: '', tipo: '' }

function detection(
  index: number,
  options: Partial<Pick<SourceMovement, 'description' | 'occurredOn' | 'direction'>> = {},
  ref = 'XX1234',
): DetectedImport {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  return DetectedImportSchema.parse({
    id,
    provider: 'outlook',
    reference: 'ejemplo',
    sourceKey: 'a'.repeat(64),
    name: 'Aviso sintético',
    receivedAt: '2026-12-01T12:00:00Z',
    kind: 'ready',
    request: {
      connection: { channel: 'email', provider: 'outlook' },
      sourceId: 'banco-de-chile.aviso-sintetico',
      institutionId: 'banco-de-chile',
      adapterVersion: 1,
      document: { key: id, name: 'Aviso sintético', issuedOn: null },
      notices: [],
      sections: [
        {
          accountId: null,
          account: { ref, unit: 'CLP', products: ['checking'] },
          records: [
            {
              key: id,
              content: {
                type: 'movement',
                movement: {
                  description: 'Aviso sin coincidencia',
                  occurredOn: '2026-12-01',
                  postedOn: '2026-12-01',
                  direction: 'out',
                  amount: { unit: 'CLP', scale: 0, minor: '100' },
                  nature: 'other',
                  externalId: null,
                  original: null,
                  installment: null,
                  locator: 'Resumen',
                  ...options,
                },
              },
            },
          ],
        },
      ],
    },
  })
}

function storeOf(archive: DetectedImport[]) {
  return {
    read: vi.fn(async ({ after }: DetectionQuery) => {
      const start = after ? archive.findIndex(({ id }) => id === after) + 1 : 0
      const records = archive.slice(start, start + 20)
      return ok({
        records,
        next: archive.length > start + 20 ? (records.at(-1)?.id ?? null) : null,
        counts: { ready: archive.length, unrecognized: 0, untrusted: 0, document: 0 },
      })
    }),
  }
}

describe('filtros del historial de Outlook', () => {
  it('combina descripción, fecha inclusiva, referencia y tipo más allá de la primera página', async () => {
    const card = '1234'
    const expected = detection(420, { description: 'Pago CAFÉ' })
    const store = storeOf([
      ...Array.from({ length: 420 }, (_, index) => detection(index)),
      expected,
      detection(421, { description: 'CAFÉ', direction: 'in' }),
      detection(422, { description: 'CAFÉ', occurredOn: '2026-11-30' }),
      detection(423, { description: 'CAFÉ' }, 'XX4321'),
    ])
    const page = await readHistory(store, null, {
      descripcion: 'cafe\u0301',
      desde: '2026-12-01',
      hasta: '2026-12-01',
      referencia: card,
      tipo: 'cargo',
    })
    expect(store.read).toHaveBeenCalledTimes(22)
    expect(page.ok && page.value.matches.map(({ id }) => id)).toEqual([`${expected.id}-${expected.id}`])
  })

  it('conserva el cursor cuando quedan avisos por escanear después del límite', async () => {
    const archive = Array.from({ length: 501 }, (_, index) => detection(index))
    const target = detection(500, { description: 'Aporte esperado' })
    archive[500] = target
    const store = storeOf(archive)
    const filters = { ...empty, descripcion: 'esperado' }
    const first = await readHistory(store, null, filters)
    if (!first.ok) throw new Error('La consulta sintética falló')
    expect(first.value).toEqual({ matches: [], next: archive[499]?.id, canContinue: true })
    const last = await readHistory(store, first.value.next, filters)
    expect(last.ok && last.value.matches[0]?.movement.description).toBe('Aporte esperado')
    expect(last.ok && last.value.next).toBeNull()
  })

  it('rechaza intervalos invertidos y referencias incompletas', () => {
    expect(validateFilters({ ...empty, desde: '2026-12-02', hasta: '2026-12-01' })).not.toBeNull()
    expect(validateFilters({ ...empty, referencia: '12' })).not.toBeNull()
  })
})
