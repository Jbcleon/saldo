import { describe, expect, it, vi } from 'vitest'
import { type HistoryFilters, readHistory, validateFilters } from '@/app/movimientos/historial-outlook/read-history'
import { noticeAfterOpening } from '@/application/dates'
import { type OpeningBasis, openingDecision, receiveSameDayOutlook } from '@/application/ingestion/detections'
import {
  AccountIdSchema,
  type DetectedImport,
  DetectedImportSchema,
  type DetectionQuery,
  ok,
  type SourceMovement,
} from '@/contracts'
import { parseNoticeTime } from '@/infrastructure/ingestion/values'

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

describe('avisos del día del saldo inicial', () => {
  const accountId = AccountIdSchema.parse('00000000-0000-4000-8000-000000000001')
  const basis: OpeningBasis = {
    accounts: [{ accountId, unit: 'CLP', status: 'open', productKind: 'checking', openedOn: '2026-12-01' }],
    links: [],
  }
  const row = detection(1)
  if (!row.request) throw new Error('Aviso de prueba incompleto')
  const request = row.request
  row.sourceKey = request.document.key

  it('distingue una transferencia posterior al saldo inicial de otra anterior el mismo día', () => {
    const on = '2026-12-01'
    const time = parseNoticeTime('Fecha martes 1 de diciembre de 2026 19:21', on)
    expect(time).toBe('19:21')
    expect(time && noticeAfterOpening(on, time, '2026-12-01T20:00:00Z')).toBe(true)
    expect(time && noticeAfterOpening(on, time, '2026-12-01T23:00:00Z')).toBe(false)
    expect(parseNoticeTime('Fecha martes 1 de diciembre de 2026', on)).toBeNull()
    expect(openingDecision(request, basis)).toBe('same_day')
    expect(openingDecision(request, basis, () => true)).toBe('recent')
    expect(openingDecision(request, { ...basis, balanceCuts: [{ accountId, through: on }] }, () => true)).toBe(
      'historical',
    )
  })

  it('prepara el aviso seleccionado y mantiene el resto fuera de la cola', async () => {
    const archive = [detection(0), row, detection(2)]
    const store = { ...storeOf(archive), acknowledge: vi.fn(async () => ok({ outcome: 'created' as const })) }
    const imports = {
      receive: vi.fn(async () =>
        ok({ outcome: 'created' as const, connectionId: row.id, batchId: row.id, added: 1, known: 0 }),
      ),
    }
    const page = await readHistory(store, archive[0]?.id ?? null, empty, basis)
    expect(page.ok && page.value.matches[0]?.prepare).toEqual({ id: row.id, after: archive[0]?.id })
    expect(
      await receiveSameDayOutlook(store, imports, basis, { id: row.id, after: archive[0]?.id ?? null }),
    ).toMatchObject({ ok: true, value: { received: 1 } })
    expect(imports.receive).toHaveBeenCalledExactlyOnceWith(request)
    expect(store.acknowledge).toHaveBeenCalledWith({ detectionId: row.id, batchId: row.id })
  })
})
