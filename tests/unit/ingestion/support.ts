import { randomUUID } from 'node:crypto'
import type { ImportStore, LedgerReader, LedgerWriter } from '@/application/ports'
import {
  type AccountId,
  type CategoryRule,
  type ConnectionRef,
  EntryIdSchema,
  fail,
  type IdempotencyKey,
  type ImportBasis,
  ImportBasisSchema,
  type ImportedRecord,
  type LinkSourceAccountRequest,
  type Money,
  money,
  type OperationBasis,
  ok,
  type PlanningBasis,
  type PostEntryRequest,
  PRODUCT_CLASS,
  type ProductKind,
  ReceiveImportRequestSchema,
  type ReconcilableEntry,
  type RecordOperation,
  type Result,
  recordReference,
  type SyncGap,
  type UnitCode,
} from '@/contracts'
import { ACCOUNTS, type AccountKey, idOf } from '../domain/support'

export const TODAY = '2026-01-20'
export const now = () => new Date('2026-01-20T15:00:00Z')
export const clp = (minor: number | bigint) => money('CLP', BigInt(minor))
export const uuid = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`

type Account = ImportBasis['accounts'][number]
export const accountOf = (key: AccountKey, extra: Partial<Account> = {}): Account => ({
  ...{
    accountId: idOf(key),
    productKind: ACCOUNTS[key].productKind as ProductKind,
    unit: ACCOUNTS[key].unit as UnitCode,
  },
  ...{ openedOn: '2025-12-01', status: 'open', ...extra },
})

type Stored = Omit<ImportedRecord, 'state' | 'entryId' | 'reviewId'> & {
  connectionId: string
  key: string
  resolution: { state: 'linked'; entryId: string } | { state: 'dismissed' } | null
}
type Entry = Omit<ReconcilableEntry, 'evidence'> & { idempotency: IdempotencyKey; request: PostEntryRequest | null }
const keyed = (from: IdempotencyKey, connectionId: string, reference: string) =>
  from.connectionId === connectionId && from.reference === reference

/**
 * Los puertos de importación y del ledger en memoria, con las reglas que promete cada contrato. Sirve para probar los casos
 * de uso; la persistencia tiene sus propias pruebas con PostgreSQL.
 */
export class MemoryStore {
  readonly accounts: Account[]
  readonly entries: Entry[] = []
  readonly reversed: Entry[] = []
  readonly records: Stored[] = []
  readonly batches: (ImportBasis['batches'][number] & {
    identity: string
    sections: string[]
    added: number
    known: number
  })[] = []
  readonly connections: (ImportBasis['connections'][number] & { cursor: string | null; syncId: string | null })[] = []
  readonly links: LinkSourceAccountRequest[] = []
  readonly rules: CategoryRule[] = []

  constructor(accounts: Account[] = [accountOf('bank'), accountOf('card')]) {
    this.accounts = accounts
  }

  /** Un asiento que ya existía, registrado a mano. `amount` lleva el signo de la cuenta. */
  existing(
    key: AccountKey,
    amount: Money,
    on: string,
    description: string,
    extra: Partial<Pick<Entry, 'kind' | 'installments'>> = {},
  ) {
    const entryId = EntryIdSchema.parse(randomUUID())
    this.entries.push({
      ...{
        entryId,
        kind: amount.minor.startsWith('-') ? 'expense' : 'income',
        occurredOn: on,
        postedOn: on,
        description,
      },
      ...{ legs: [{ accountId: idOf(key), amount }], installments: null, request: null },
      ...{ idempotency: { source: 'manual', connectionId: null, reference: entryId }, ...extra },
    })
    return entryId
  }

  connection(ref: ConnectionRef) {
    const known = this.connections.find(({ channel, provider }) => channel === ref.channel && provider === ref.provider)
    if (known !== undefined) return known
    const created = {
      ...{ id: randomUUID(), ...ref, lastSyncedAt: null, attempt: null, gaps: [] as SyncGap[], skipped: null },
      ...{ cursor: null, syncId: null },
    }
    this.connections.push(created)
    return created
  }

  /** Deja sin efecto un asiento, como una reversión. Su clave queda gastada. */
  reverse(entryId: string) {
    const index = this.entries.findIndex((entry) => entry.entryId === entryId)
    this.reversed.push(...this.entries.splice(index, 1))
    for (const record of this.records) {
      if (record.resolution?.state === 'linked' && record.resolution.entryId === entryId) record.resolution = null
    }
  }

  attemptOf({ id, connectionId }: Pick<Stored, 'id' | 'connectionId'>) {
    let attempt = 1
    while (this.reversed.some(({ idempotency }) => keyed(idempotency, connectionId, recordReference(id, attempt)))) {
      attempt++
    }
    return attempt
  }

  view({ connectionId, key: _, resolution, ...record }: Stored): ImportedRecord {
    const reference = recordReference(record.id, this.attemptOf({ id: record.id, connectionId }))
    const entry = this.entries.find(({ idempotency }) => keyed(idempotency, connectionId, reference))
    if (entry !== undefined) return { ...record, state: 'confirmed', entryId: entry.entryId, reviewId: null }
    if (resolution === null) return { ...record, state: 'pending', entryId: null, reviewId: null }
    const entryId = resolution.state === 'linked' ? EntryIdSchema.parse(resolution.entryId) : null
    return { ...record, state: resolution.state, entryId, reviewId: null }
  }

  evidenceOf(entryId: string) {
    return this.records
      .map((record) => this.view(record))
      .flatMap((record) =>
        record.entryId === entryId && record.accountId !== null
          ? [{ batchId: record.batchId, sourceId: record.sourceId, accountId: record.accountId }]
          : [],
      )
  }

  readonly imports: ImportStore = {
    receive: async (input) => {
      // La base recibe JSON: lo que no cumpla el contrato tampoco entraría allí.
      const request = ReceiveImportRequestSchema.parse(JSON.parse(JSON.stringify(input)))
      const { connection: ref, document, sourceId, institutionId, adapterVersion } = request
      const connection = this.connection(ref)
      const identity = JSON.stringify([connection.id, document.key, sourceId, adapterVersion])
      const before = this.batches.filter((batch) => batch.identity === identity)
      const received = new Set(before.flatMap(({ sections }) => sections))
      const sectionOf = ({ ref, unit }: { ref: string | null; unit: string }) => JSON.stringify([ref, unit])
      const fresh = request.sections.filter(({ account }) => !received.has(sectionOf(account)))
      const [first] = before
      if (first !== undefined && fresh.length === 0) {
        const { id: batchId, added, known } = first
        return ok({ outcome: 'replayed', connectionId: connection.id, batchId, added, known })
      }
      const batchId = randomUUID()
      const skipped = request.sections.filter((section) => !fresh.includes(section))
      let [added, known] = [0, skipped.reduce((sum, { records }) => sum + records.length, 0)]
      for (const { account, accountId, records } of fresh) {
        const linked = this.links.find(
          (link) => link.institutionId === institutionId && link.ref === account.ref && link.unit === account.unit,
        )
        const fits = (id: string | undefined) => {
          const found = this.accounts.find((item) => item.accountId === id)
          return found !== undefined && account.products.includes(found.productKind)
        }
        const target = accountId ?? (fits(linked?.accountId) ? (linked?.accountId ?? null) : null)
        if (accountId !== null) {
          const found = this.accounts.find((item) => item.accountId === accountId)
          if (found === undefined) return fail('not_found')
          if (found.unit !== account.unit) return fail('unit_mismatch')
          if (found.status === 'closed') return fail('account_closed')
          if (!fits(accountId)) return fail('invalid_input')
        }
        if (accountId !== null && account.ref !== null && linked === undefined) {
          this.links.push({ institutionId, ref: account.ref, unit: account.unit, accountId })
        }
        for (const { key, content } of records) {
          if (this.records.some((record) => record.connectionId === connection.id && record.key === key)) known++
          else {
            added++
            this.records.push({
              ...{ id: randomUUID(), batchId, institutionId, sourceId, account, accountId: target, content },
              ...{ connectionId: connection.id, key, resolution: null },
            })
          }
        }
      }
      this.batches.push({
        ...{ id: batchId, connectionId: connection.id, institutionId, sourceId, name: document.name },
        ...{ receivedAt: now().toISOString(), notices: request.notices, identity, added, known },
        sections: fresh.map(({ account }) => sectionOf(account)),
        records: { pending: 0, confirmed: 0, linked: 0, dismissed: 0 },
      })
      return ok({ outcome: 'created', connectionId: connection.id, batchId, added, known })
    },
    record: async (id) => {
      const stored = this.records.find((record) => record.id === id)
      const connection = this.connections.find((item) => item.id === stored?.connectionId)
      if (stored === undefined || connection === undefined) return fail('not_found')
      const { id: connectionId, channel } = connection
      return ok({
        record: this.view(stored),
        connection: { id: connectionId, channel },
        attempt: this.attemptOf(stored),
      })
    },
    resolve: async (request) => {
      const stored = this.records.find((record) => record.id === request.recordId)
      if (stored === undefined) return fail('not_found')
      const { state, entryId, accountId, batchId } = this.view(stored)
      const done = (next: typeof state) => ok({ outcome: 'created' as const, recordId: stored.id, state: next })
      if (request.action === 'link') {
        if (state === 'linked' && entryId === request.entryId) {
          return ok({ outcome: 'replayed', recordId: stored.id, state: 'linked' })
        }
        if (state !== 'pending') return fail('already_resolved')
        const entry = this.entries.find((item) => item.entryId === request.entryId)
        if (entry === undefined) return fail('not_found')
        if (!entry.legs.some((leg) => leg.accountId === accountId)) return fail('invalid_input')
        const repeated = this.evidenceOf(entry.entryId).some((e) => e.batchId === batchId && e.accountId === accountId)
        if (repeated) return fail('already_resolved')
        stored.resolution = { state: 'linked', entryId: entry.entryId }
        return done('linked')
      }
      if (request.action === 'reopen') {
        if (state === 'confirmed') return fail('already_resolved')
        stored.resolution = null
        return done('pending')
      }
      if (state !== 'pending') return fail('already_resolved')
      if (request.action === 'assign') stored.accountId = request.accountId
      else stored.resolution = { state: 'dismissed' }
      return done(request.action === 'assign' ? 'pending' : 'dismissed')
    },
    linkAccount: async (request) => {
      const found = this.accounts.find((item) => item.accountId === request.accountId)
      if (found === undefined) return fail('not_found')
      this.links.push(request)
      const pending = this.records.filter(
        ({ institutionId, account, accountId }) =>
          accountId === null &&
          institutionId === request.institutionId &&
          account.ref === request.ref &&
          account.unit === request.unit &&
          account.products.includes(found.productKind),
      )
      for (const record of pending) record.accountId = request.accountId
      return ok({ accountId: request.accountId, updated: pending.length })
    },
    saveRule: async ({ idempotency: _, ruleId, ...rule }) => {
      const id = ruleId ?? randomUUID()
      this.rules.push({ id, ...rule })
      return ok({ outcome: 'created', ruleId: id })
    },
    startSync: async ({ connection: ref }) => {
      const connection = this.connection(ref)
      if (connection.syncId !== null) return fail('sync_in_progress')
      connection.syncId = randomUUID()
      const { id: connectionId, syncId, cursor, lastSyncedAt } = connection
      return ok({ connectionId, syncId, cursor, lastSyncedAt })
    },
    finishSync: async (request) => {
      const connection = this.connections.find(({ syncId }) => syncId === request.syncId)
      if (connection === undefined) return fail('stale_position')
      connection.syncId = null
      if (request.result === 'completed') {
        connection.cursor = request.cursor
        connection.lastSyncedAt = now().toISOString()
        connection.skipped = { ignored: request.ignored, unreadable: request.unreadable }
        if (request.gap !== null) connection.gaps.push(request.gap)
      } else connection.attempt = { startedAt: now().toISOString(), state: request.reason }
      return ok({ outcome: 'created', connectionId: connection.id })
    },
    basis: async () => {
      const pending = this.records.map((record) => this.view(record)).filter(({ state }) => state === 'pending')
      return ok(
        ImportBasisSchema.parse({
          ...{ today: TODAY, accounts: this.accounts, links: this.links, rules: this.rules },
          connections: this.connections.map(({ cursor: _c, syncId: _s, ...connection }) => connection),
          batches: this.batches.map(({ identity: _i, added: _a, known: _k, sections: _s, ...batch }) => batch),
          ...{ pending, pendingCount: pending.length },
          entries: this.entries.map(({ idempotency: _i, request: _r, ...entry }) => ({
            ...entry,
            evidence: this.evidenceOf(entry.entryId),
          })),
        }),
      )
    },
  }

  readonly reader = {
    operationBasis: async ({ accountIds }: { accountIds: AccountId[] }): Promise<Result<OperationBasis>> =>
      ok({
        ...{ bookUnit: 'CLP', refundOf: null, officialQuotes: [] },
        accounts: accountIds.map((accountId) => {
          const account = this.accounts.find((item) => item.accountId === accountId)
          if (account === undefined) throw new Error('cuenta desconocida')
          const { productKind, unit, status } = account
          const balance = money(unit, PRODUCT_CLASS[productKind] === 'liability' ? -900_000n : 5_000_000n)
          return {
            accountId,
            productKind,
            unit,
            status,
            version: 1,
            openingKnown: true,
            quantity: balance,
            cost: balance,
          }
        }),
      }),
    recorded: async ({ idempotency }: { idempotency: IdempotencyKey }) => {
      // Como en la base, una clave sigue ocupada aunque su asiento se haya revertido.
      const found = [...this.entries, ...this.reversed].find(
        (entry) => JSON.stringify(entry.idempotency) === JSON.stringify(idempotency),
      )
      return ok(found === undefined ? null : { outcome: 'replayed' as const, entryId: found.entryId })
    },
    entryDetail: async () => fail('unavailable'),
  } as unknown as LedgerReader

  readonly ledger = {
    post: async (request: PostEntryRequest) => {
      const entryId = EntryIdSchema.parse(randomUUID())
      const { kind, occurredOn, postedOn, description, postings } = request.draft
      this.entries.push({
        ...{ entryId, kind: kind as Entry['kind'], occurredOn, postedOn, description, installments: null, request },
        legs: postings.flatMap(({ account, amount }) =>
          account.kind === 'account' ? [{ accountId: account.id, amount }] : [],
        ),
        idempotency: request.idempotency,
      })
      return ok({ outcome: 'created' as const, entryId })
    },
  } as unknown as LedgerWriter
}

/** Planificación sin compromisos, salvo los que se indiquen. */
export const planningOf = (extra: Partial<Pick<PlanningBasis, 'recurrences' | 'loans'>> = {}) =>
  ({ recurrences: [], loans: [], overview: { today: TODAY }, ...extra }) as unknown as PlanningBasis

export type Reviewed = Omit<RecordOperation, 'idempotency'>
