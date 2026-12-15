import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { profileOf } from '@/application/ingestion/adapters'
import { importDocument, inspectDocument } from '@/application/ingestion/documents'
import { confirmRecord, readImports } from '@/application/ingestion/review'
import { syncFeed } from '@/application/ingestion/sync'
import { InstitutionProfileSchema, money, ok } from '@/contracts'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { INSTITUTIONS } from '@/infrastructure/ingestion/institutions'
import { SimulatedMailbox } from '@/infrastructure/ingestion/mail/simulated'
import { expectOk, idOf, quote } from '../domain/support'
import { fictionalCooperative } from './fictional'
import { accountOf, MemoryStore, now, planningOf } from './support'

// Cada documento se lee en un hilo nuevo, que tarda en partir si el equipo está ocupado.
vi.setConfig({ testTimeout: 30_000 })

const ROOT = new URL('../../../', import.meta.url).pathname
const EXPORT = new TextEncoder().encode('COOPERATIVA FICTICIA;;\n2026-01-15;Librería Inventada;-1250\n')

describe('agregar una institución', () => {
  // Lo único que cambia: una entrada más en la lista de instituciones.
  const catalog = { ...CATALOG, institutions: [...INSTITUTIONS, fictionalCooperative] }
  const institutionId = fictionalCooperative.id

  it('declara sus capacidades a partir de sus adaptadores', () => {
    for (const institution of catalog.institutions) {
      expect(InstitutionProfileSchema.parse(profileOf(institution)).id).toBe(institution.id)
    }
  })

  it('recorre documento, correo, conciliación y registro con los procesos de siempre', async () => {
    const store = new MemoryStore([accountOf('dollars')])
    const document = { name: 'exportacion.csv', bytes: EXPORT, institutionId: null }
    expect(expectOk(await inspectDocument(document, catalog))).toMatchObject({ institutionId })
    const { imports } = store
    const ports = { ...catalog, imports }
    expect(expectOk(await importDocument({ ...document, accounts: [idOf('dollars')] }, ports)).added).toBe(1)

    // El correo del mismo hecho llega sin decir la cuenta: la reconoce por el vínculo que dejó el documento.
    const message = { from: 'alertas@example.org', authenticated: true, subject: 'Alerta' }
    const mailbox = new SimulatedMailbox([
      { id: 'a', ...message, receivedAt: '2026-01-15T15:00:00Z', text: '2026-01-15|LIBRERIA INVENTADA|-1250' },
    ])
    expect(expectOk(await syncFeed(mailbox, ({ mails }) => mails, ports, now)).added).toBe(1)

    const planning = { basis: async () => ok(planningOf()) }
    const { basis, proposals } = expectOk(await readImports({ imports, planning }))
    const [fromFile, fromMail] = basis.pending
    expect(fromMail?.accountId).toBe(idOf('dollars'))
    expect(proposals[0]).toMatchObject({ operation: 'expense', duplicates: [fromMail?.id], blockers: [] })

    const confirmed = await confirmRecord(
      {
        recordId: fromFile?.id ?? '',
        operation: {
          ...{ type: 'expense', accountId: idOf('dollars'), amount: money('USD', 1_250n) },
          ...{ occurredOn: '2026-01-15', postedOn: '2026-01-15', description: 'Librería' },
          fxQuotes: [quote('USD', '950')],
        },
        ...{ splits: [], installments: null, obligation: null, also: [fromMail?.id ?? ''] },
      },
      { ...store, planning } as unknown as Parameters<typeof confirmRecord>[1],
      now,
    )
    expect(expectOk(confirmed)).toMatchObject({ state: 'posted', also: [{ result: { ok: true } }] })
    expect(store.entries).toHaveLength(1)
    expect(store.evidenceOf(store.entries[0]?.entryId ?? '')).toHaveLength(2)
  })

  it('dos instituciones que reconocen lo mismo no se resuelven adivinando', async () => {
    const twin = { ...fictionalCooperative, id: 'otra' as typeof institutionId }
    const ambiguous = { ...catalog, institutions: [fictionalCooperative, twin] }
    const document = { name: 'a', bytes: EXPORT, institutionId: null }
    expect(await inspectDocument(document, ambiguous)).toMatchObject({ error: { detail: 'ambiguous' } })
    expect((await inspectDocument({ ...document, institutionId }, ambiguous)).ok).toBe(true)
  })
})

describe('ninguna institución se filtra fuera de sus adaptadores', () => {
  const filesIn = (folder: string): string[] =>
    readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(tsx?|sql)$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))
  const sources = ['src', 'db/migrations'].flatMap(filesIn).map((file) => ({
    file: file.slice(ROOT.length),
    text: readFileSync(file, 'utf8'),
  }))
  const HOME = 'src/infrastructure/ingestion/institutions/'

  it('el resto del código no nombra a una institución', () => {
    const names = INSTITUTIONS.flatMap(({ id, name }) => [id, name, id.replaceAll('-', '')])
    const pattern = new RegExp(names.join('|'), 'i')
    expect(sources.length).toBeGreaterThan(100)
    const leaks = sources.filter(({ file, text }) => !file.startsWith(HOME) && pattern.test(text))
    expect(leaks.map(({ file }) => file)).toEqual([])
  })

  it('solo el registro importa sus adaptadores, y solo la composición importa el registro', () => {
    const importing = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ file }) => file)
    expect(importing(/from '.*banco-de-chile/)).toEqual([`${HOME}index.ts`])
    expect(importing(/from '.*\/institutions'/).filter((file) => !file.startsWith('src/contracts/'))).toEqual([
      'src/infrastructure/ingestion/catalog.ts',
    ])
  })
})
