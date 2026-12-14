import { afterAll, beforeAll, expect, it } from 'vitest'
import { importDocument, inspectDocument } from '@/application/ingestion/documents'
import {
  type ConfirmRecord,
  confirmRecord,
  confirmStatement,
  linkRecord,
  readImports,
} from '@/application/ingestion/review'
import { syncFeed } from '@/application/ingestion/sync'
import type { ImportProposal } from '@/contracts'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { SimulatedMailbox } from '@/infrastructure/ingestion/mail/simulated'
import { LOCAL_SUBJECT } from '@/infrastructure/runtime'
import { loadScenario } from '../../../scripts/db/scenario'
import { publishQuotes, seedOwner } from '../../../scripts/db/seed.mjs'
import { samplesFor } from '../../../scripts/ingestion/samples'
import { createDatabase, type TestDatabase, unwrap } from '../db/harness'
import { sessionFor, TODAY } from './support'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
})
// Al terminar se comprueba toda la historia, como al restaurar un respaldo.
afterAll(() => db.drop())

it('documentos y avisos ficticios se concilian con lo registrado sin contar nada dos veces', {
  timeout: 120_000,
}, async () => {
  const within = async (client: TestDatabase['api'], run: () => Promise<unknown>) => {
    await client.query('begin')
    await run()
    await client.query('commit')
  }
  await within(db.admin, () => publishQuotes(db.admin, 'saldo_migrator'))
  const session = await sessionFor(db, LOCAL_SUBJECT)
  await within(db.api, () => seedOwner(db.api, LOCAL_SUBJECT, { accounts: false }))
  await loadScenario(session, TODAY)
  const { files, mails } = await samplesFor(session, TODAY)
  const accounts = unwrap(await session.reader.accounts())
  const balances = async () =>
    new Map(unwrap(await session.reader.accounts()).map(({ id, balance }) => [id, balance] as const))
  const entries = async () => (await db.admin.query('select count(*)::int from public.journal_entries')).rows[0].count

  const load = async (name: string) => {
    const file = files.find((item) => item.name === name)
    if (file === undefined) throw new Error(`falta ${name}`)
    const document = { ...file, institutionId: null }
    const { parsed } = unwrap(await inspectDocument(document, CATALOG))
    const chosen = parsed.sections.map(
      ({ account }) =>
        accounts.find(({ unit, productKind }) => unit === account.unit && account.products.includes(productKind))?.id ??
        null,
    )
    return importDocument({ ...document, accounts: chosen }, { ...CATALOG, imports: session.imports })
  }
  const before = await balances()
  const written = await entries()
  expect(unwrap(await load('cartola.xlsx'))).toMatchObject({ outcome: 'created', known: 0 })
  expect(unwrap(await load('cartola.xlsx')).outcome).toBe('replayed')
  expect(unwrap(await load('tarjeta-estado-de-cuenta.pdf')).outcome).toBe('created')

  // Sincronizar dos veces no agrega nada la segunda.
  const mailbox = new SimulatedMailbox(mails)
  const sync = async () =>
    unwrap(
      await syncFeed(mailbox, ({ mails: adapters }) => adapters, {
        imports: session.imports,
        institutions: CATALOG.institutions,
      }),
    )
  expect((await sync()).added).toBeGreaterThan(0)
  expect((await sync()).added).toBe(0)
  // Recibir no escribe en el ledger.
  expect(await entries()).toBe(written)

  const { basis, proposals } = unwrap(await readImports(session))
  const strong = proposals.flatMap(({ recordId, matches: [best] }) =>
    best?.strength === 'strong' ? [{ recordId, entryId: best.entryId }] : [],
  )
  expect(strong.length).toBeGreaterThan(5)
  for (const match of strong) unwrap(await linkRecord(match, session))
  expect(await entries()).toBe(written)
  expect(await balances()).toEqual(before)

  // Lo nuevo se confirma y cambia el saldo una sola vez, aunque se repita.
  const isNew = ({ matches, duplicates, blockers, operation }: ImportProposal) =>
    matches.length === 0 && duplicates.length === 0 && blockers.length === 0 && operation === 'expense'
  const fresh = proposals.find(isNew)
  const record = basis.pending.find(({ id }) => id === fresh?.recordId)
  if (record?.content.type !== 'movement' || record.accountId === null) throw new Error('falta un movimiento nuevo')
  const { amount, occurredOn, postedOn, description } = record.content.movement
  const command: ConfirmRecord = {
    ...{ recordId: record.id, splits: [], installments: null, obligation: null, also: [] },
    operation: {
      ...{ type: 'expense', accountId: record.accountId, amount, occurredOn, postedOn, description, fxQuotes: [] },
    },
  }
  for (let i = 0; i < 2; i++) expect(unwrap(await confirmRecord(command, session)).state).toBe('posted')
  expect(await entries()).toBe(written + 1)

  const bill = basis.pending.find(({ content }) => content.type === 'statement')
  for (const outcome of ['created', 'replayed']) {
    expect(unwrap(await confirmStatement({ recordId: bill?.id ?? '' }, session)).outcome).toBe(outcome)
  }

  const query = { accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 100 }
  const { items } = unwrap(await session.reader.movements(query))
  expect(new Set(items.map(({ origin }) => origin))).toEqual(new Set(['manual', 'imported', 'reconciled']))
  const after = unwrap(await readImports(session)).basis
  expect(after.pendingCount).toBe(basis.pendingCount - strong.length - 2)
})
