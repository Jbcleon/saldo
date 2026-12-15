import { afterAll, beforeAll, expect, it } from 'vitest'
import { readCards } from '@/application/cards'
import { inspectDocument } from '@/application/ingestion/documents'
import { readWith } from '@/application/ingestion/registry'
import { readPlanning } from '@/application/planning'
import { money } from '@/contracts'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { LOCAL_SUBJECT } from '@/infrastructure/runtime'
import { loadScenario } from '../../scripts/db/scenario'
import { publishQuotes, seedOwner } from '../../scripts/db/seed.mjs'
import { samplesFor } from '../../scripts/ingestion/samples'
import { daysAgo, sessionFor, TODAY } from './application/support'
import { createDatabase, type TestDatabase, unwrap } from './db/harness'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
  await inTransaction(db.admin, () => publishQuotes(db.admin, 'saldo_migrator'))
})
// Al terminar se comprueba toda la historia, como al restaurar un respaldo.
afterAll(() => db.drop())

const inTransaction = async (client: TestDatabase['api'], run: () => Promise<unknown>) => {
  await client.query('begin')
  await run()
  await client.query('commit')
}
async function ownerWith(subject: string) {
  const session = await sessionFor(db, subject)
  await inTransaction(db.api, () => seedOwner(db.api, subject, { accounts: false }))
  return session
}
const rows = async (sql: string) => (await db.admin.query(sql)).rows[0].count

it('muestra cada parte de la planificación y repetirlo no agrega nada', { timeout: 120_000 }, async () => {
  const session = await ownerWith(LOCAL_SUBJECT)
  await loadScenario(session, TODAY)
  const commands = 'select count(*)::int from private.commands'
  const before = await rows(commands)
  await loadScenario(session, TODAY)
  expect(await rows(commands)).toBe(before)

  const { availability, occurrences, loans, goals } = unwrap(await readPlanning(null, session))
  // Vencido sin confirmar, pagado sin vincular, por vencer y por cobrar.
  expect(availability.unconfirmed.map(({ expectedOn }) => expectedOn)).toEqual([daysAgo(4), daysAgo(2)])
  expect(availability.possiblyPaid.map(({ expectedOn }) => expectedOn)).toEqual([daysAgo(2)])
  expect(availability.incomes.map(({ description }) => description)).toEqual(['Sueldo'])
  expect(new Set(availability.payments.map(({ kind }) => kind))).toEqual(new Set(['card', 'recurrence', 'loan']))
  expect(new Set(occurrences.map(({ state }) => state))).toEqual(
    new Set(['expected', 'confirmed', 'review', 'paid', 'skipped']),
  )
  expect(availability.free).toMatchObject({ state: 'estimated' })
  expect(availability).toMatchObject({ undated: [], overReserved: [], unscheduled: [] })
  expect(availability.covered).toMatchObject({ value: { minor: '180000' } })
  expect(loans).toMatchObject([{ settled: 6, pending: 12, unconfirmed: [], next: { number: 13, dueOn: daysAgo(-6) } }])
  expect(goals).toHaveLength(3)
  expect(unwrap(await session.reader.overview()).reviewCount).toBe(0)

  for (const account of unwrap(await session.reader.accounts())) {
    const { balance } = account
    if (balance.state !== 'known' || account.productKind === 'credit_card' || account.productKind === 'consumer_loan')
      continue
    expect(BigInt(balance.value.minor), account.name).toBeGreaterThan(0n)
  }
})

// Meses cortos, fin de mes y cambio de año corren las fechas de cierre, vencimiento y pago.
it.each(['2026-08-30', '2026-10-31'])('se arma igual al %s', { timeout: 120_000 }, async (today) => {
  const session = await ownerWith(`auth-${today}`)
  await loadScenario(session, today)
  const [card] = unwrap(await readCards(null, session))
  // Lo facturado coincide con lo que registró el ledger.
  expect(card?.statement?.difference).toEqual({ state: 'known', value: money('CLP', 0n) })
  const [loan] = unwrap(await session.planning.basis()).loans
  expect(loan?.settled).toHaveLength(6)
  expect(loan?.installments).toHaveLength(18)

  // Los documentos ficticios corresponden a ese escenario: cada uno se reconoce y sus saldos cuadran.
  const { files, mails } = await samplesFor(session, today)
  const statement = unwrap(await session.cards.basis({ accountId: card?.accountId ?? null }))[0]?.statement
  for (const { name, bytes } of files) {
    const { parsed } = unwrap(await inspectDocument({ name, bytes, institutionId: null }, CATALOG))
    expect(parsed.notices, name).toEqual(name.endsWith('.ofx') ? [{ code: 'totals_missing', locator: 'CLP' }] : [])
    if (name.startsWith('tarjeta')) {
      const { id: _, ...billed } = statement ?? { id: '' }
      expect(parsed.sections[0]?.statement, name).toEqual(billed)
    }
  }
  const readings = mails.map((mail) => readWith(mail, CATALOG.institutions, (item) => item.mails, null).ok)
  expect(readings).toEqual([true, true, true, true, true, true, false, false, false])
})
