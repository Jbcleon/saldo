import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { Client, DatabaseError } from 'pg'
import { vi } from 'vitest'
import {
  type AccountId,
  type CategoryId,
  type EntryId,
  type FxQuote,
  type Money,
  money,
  type OperationBasis,
  ok,
  type PostEntryRequest,
  type Posting,
  type ProductKind,
  type RecordOperation,
  type Result,
  type UnitCode,
} from '@/contracts'
import { buildOperation, operationContext } from '@/domain/ledger'
import { createLedger, type RpcClient } from '@/infrastructure/db/ledger'
import { supabaseMigration } from '@/infrastructure/supabase/migrations'
import { ACCOUNTS, type AccountKey } from '../../cases/operations'
import { requireLocalTarget } from '../../support/targets'

const MIGRATIONS = new URL('../../../db/migrations/', import.meta.url)
// Al cerrar cada base se recalcula toda su historia: con muchas secuencias tarda más que el límite habitual.
vi.setConfig({ hookTimeout: 600_000 })

export const migrationFiles = () => readdirSync(MIGRATIONS).sort()
export const migrationSql = (file: string) => readFileSync(new URL(file, MIGRATIONS), 'utf8')
export const schemaVersion = () => migrationFiles().at(-1) ?? ''

/** La suite crea y borra bases: además de local, el destino debe declararse de prueba. */
function target(): URL {
  const url = new URL(requireLocalTarget('SALDO_TEST_DATABASE_URL', ['postgresql:', 'postgres:']))
  if (!/^\/saldo_test(_[a-z0-9]+)?$/.test(url.pathname)) throw new Error('La base de pruebas debe llamarse saldo_test')
  return url
}

async function connect(database?: string): Promise<Client> {
  const url = target()
  if (database !== undefined) url.pathname = `/${database}`
  const client = new Client({ connectionString: url.href })
  await client.connect()
  return client
}

export type Role = 'anon' | 'authenticated' | 'service_role'
export type Session = { role: Role; subject: string | null }
export const user = (subject: string): Session => ({ role: 'authenticated', subject })
export const ANON: Session = { role: 'anon', subject: null }
export const SERVICE: Session = { role: 'service_role', subject: null }

/** Una solicitud como la haría la Data API: una transacción, con el rol y los datos del JWT. */
export async function asSession<T>(client: Client, session: Session, run: () => Promise<T>): Promise<T> {
  await client.query('begin')
  try {
    await client.query(`set local role ${session.role}`)
    const claims = JSON.stringify(session.subject === null ? {} : { sub: session.subject, role: session.role })
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [claims])
    const result = await run()
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}

const rpcOver = (client: Client, session: Session): RpcClient => ({
  async rpc(name, { request }) {
    try {
      const { rows } = await asSession(client, session, () =>
        client.query(`select public.${name}($1::jsonb)::text as data`, [JSON.stringify(request)]),
      )
      return { data: JSON.parse(rows[0].data), error: null }
    } catch (error) {
      if (error instanceof DatabaseError) return { data: null, error: { message: error.message, code: error.code } }
      throw error
    }
  },
})

/**
 * Base nueva y aislada, migrada por un rol sin superusuario, como en un servicio administrado. Con `until`, queda antes de
 * esa migración y `upgrade` aplica el resto: así se prueba actualizar una base con datos.
 */
export async function createDatabase(
  until?: string,
  provider: 'local' | 'supabase' = process.env.SALDO_TEST_PROVIDER === 'supabase' ? 'supabase' : 'local',
  adaptMigration?: (name: string, sql: string) => string,
) {
  const name = `saldo_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`
  const root = await connect()
  await root.query(`create database ${name}`)
  const clients: Client[] = []
  const open = async (role: string) => {
    const client = await connect(name)
    clients.push(client)
    await client.query(`set session authorization ${role}`)
    return client
  }

  const platform = await connect(name)
  await platform.query(readFileSync(new URL('../../../db/local/platform.sql', import.meta.url), 'utf8'))
  if (provider === 'supabase') {
    // Perfil local de Auth UUID: nunca modifica funciones de un proveedor remoto.
    await platform.query(
      'alter default privileges for role saldo_migrator in schema public grant execute on functions to anon, authenticated, service_role',
    )
    await platform.query('revoke usage on schema auth from public')
    await platform.query('grant usage on schema auth to saldo_migrator, authenticated, anon, service_role')
    await platform.query('drop function auth.uid()')
    await platform.query(
      "create function auth.uid() returns uuid language sql stable set search_path = '' as $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$",
    )
  }
  await platform.end()
  const admin = await open('saldo_migrator')
  const first = until === undefined ? migrationFiles().length : migrationFiles().indexOf(until)
  if (first < 0) throw new Error(`No existe la migración ${until}`)
  const migrate = async (files: string[]) => {
    for (const file of files) {
      await admin.query('begin')
      const sql = migrationSql(file)
      await admin.query(
        adaptMigration ? adaptMigration(file, sql) : provider === 'supabase' ? supabaseMigration(file, sql) : sql,
      )
      await admin.query('commit')
    }
  }
  await migrate(migrationFiles().slice(0, first))
  const api = await open('saldo_api')

  return {
    admin,
    api,
    upgrade: () => migrate(migrationFiles().slice(first)),
    connect: () => open('saldo_api'),
    ledger: (session: Session, client = api) => createLedger(rpcOver(client, session)),
    rpc: (session: Session, client = api) => rpcOver(client, session),
    async provision(subject: string, baseUnit: UnitCode = 'CLP'): Promise<string> {
      const { rows } = await admin.query('select private.provision_owner($1, $2, $3) as id', [
        subject,
        baseUnit,
        'Alta de prueba',
      ])
      return rows[0].id
    },
    /** Carga una publicación oficial, como lo haría el administrador. Si corrige otra de la misma fecha, la revoca. */
    async publish({ base, quote: unit, rate, date, reference, provider }: FxQuote): Promise<void> {
      await admin.query(
        `update public.official_quotes set revoked_at = clock_timestamp()
         where (provider, base, quote, published_for) = ($1, $2, $3, $4) and revoked_at is null`,
        [provider, base, unit, date],
      )
      await admin.query(
        `insert into public.official_quotes (provider, base, quote, rate, published_for, reference)
         values ($1, $2, $3, $4, $5, $6)`,
        [provider, base, unit, rate, date, reference],
      )
    },
    /** Todo lo que la base aceptó durante la prueba tiene que poder restaurarse. */
    async drop(verify = true) {
      if (verify) await admin.query('select private.verify_ledger()')
      for (const client of clients) await client.end()
      await root.query(`drop database ${name} with (force)`)
      await root.end()
    },
  }
}
export type TestDatabase = Awaited<ReturnType<typeof createDatabase>>

export const manual = (reference: string = randomUUID()) => ({
  source: 'manual' as const,
  connectionId: null,
  reference,
})

export function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { code: string; detail?: string } }): T {
  if (!result.ok) throw new Error(`${result.error.code} ${result.error.detail ?? ''}`)
  return result.value
}

type Ledger = ReturnType<TestDatabase['ledger']>

export async function openAccount(ledger: Ledger, productKind: ProductKind, unit: UnitCode, openingKnown = true) {
  const opened = await ledger.openAccount({
    idempotency: manual(),
    account: { name: `${productKind} ${unit}`, institution: null, productKind, unit, openedOn: '2026-01-01' },
    opening: null,
    openingKnown,
  })
  return unwrap(opened).accountId
}

export const createCategory = async (ledger: Ledger, name: string, parentId: CategoryId | null = null) =>
  unwrap(await ledger.categories.create({ name, parentId })).id

/** Los casos compartidos usan identificadores fijos. Cada uno se reemplaza por el de una fila real. */
export function translator() {
  const ids = new Map<string, string>()
  const apply = <T>(value: T): T =>
    JSON.parse([...ids].reduce((text, [fixed, real]) => text.replaceAll(fixed, real), JSON.stringify(value)))
  return { ids, apply }
}

/** Abre las cuentas de los casos compartidos, con saldo cero conocido. */
export async function openCaseAccounts(ledger: Ledger) {
  const translate = translator()
  const opened = {} as Record<AccountKey, AccountId>
  for (const [key, { id, productKind, unit }] of Object.entries(ACCOUNTS)) {
    opened[key as AccountKey] = await openAccount(ledger, productKind, unit)
    translate.ids.set(id, opened[key as AccountKey])
  }
  return { ...translate, opened }
}

export const DAY = '2026-01-15'
const common = (fxQuotes: FxQuote[]) => ({
  idempotency: manual(),
  occurredOn: DAY,
  postedOn: '2026-01-16',
  description: 'Caso sintético',
  fxQuotes,
})

export const quote = (base: UnitCode, rate: string): FxQuote => ({
  base,
  quote: 'CLP',
  rate,
  date: DAY,
  source: 'operation',
  reference: null,
})
export const UF: FxQuote = {
  ...quote('CLF', '40000'),
  source: 'official',
  provider: 'sii_uf',
  reference: 'Publicación UF sintética',
}

export const single = (
  type: 'expense' | 'income',
  accountId: AccountId,
  amount: Money,
  fxQuotes: FxQuote[] = [],
): RecordOperation => ({ ...common(fxQuotes), type, accountId, amount })
export const clpSingle = (type: 'expense' | 'income', accountId: AccountId, minor: bigint) =>
  single(type, accountId, money('CLP', minor))

export const transfer = (
  type: 'own_transfer' | 'debt_payment',
  [fromAccountId, amountOut]: [AccountId, Money],
  [toAccountId, amountIn]: [AccountId, Money],
  fxQuotes: FxQuote[] = [],
  fee: Money | null = null,
): RecordOperation => ({ ...common(fxQuotes), type, fromAccountId, toAccountId, amountOut, amountIn, fee })

export const refund = (
  accountId: AccountId,
  amount: Money,
  relatedEntryId: EntryId,
  fxQuotes: FxQuote[] = [],
  portion: Money | null = amount,
): RecordOperation => ({
  ...common(fxQuotes),
  type: 'refund',
  accountId,
  amount,
  relatedEntryId,
  historicalPortion: portion && { amount: portion, reference: 'Porción sintética confirmada' },
})

export const basisQuery = (operation: RecordOperation) => ({
  accountIds: 'amountOut' in operation ? [operation.fromAccountId, operation.toAccountId] : [operation.accountId],
  quotesOn: operation.occurredOn,
  relatedEntryId: operation.type === 'refund' ? operation.relatedEntryId : null,
})

/** Lee los saldos y construye la solicitud con el motor, como la aplicación. */
export async function prepare(ledger: Ledger, operation: RecordOperation): Promise<Result<PostEntryRequest>> {
  const basis = await ledger.operationBasis(basisQuery(operation))
  if (!basis.ok) return basis
  const built = buildOperation(operation, operationContext(basis.value))
  if (!built.ok) return built
  const { draft, basis: read } = built.value
  return ok({ idempotency: operation.idempotency, draft, basis: read })
}

export async function post(ledger: Ledger, operation: RecordOperation) {
  const request = await prepare(ledger, operation)
  return request.ok ? ledger.post(request.value) : request
}

/**
 * Solicitud armada sin pasar por el motor, como la de un cliente que llama directamente a la Data API. Declara los
 * saldos vigentes, así que solo puede fallar por la operación misma.
 */
export function rawRequest(operation: RecordOperation, basis: OperationBasis, postings: Posting[] = []) {
  const { idempotency, occurredOn, postedOn, description, ...intent } = operation
  return {
    idempotency,
    draft: {
      kind: intent.type,
      occurredOn,
      postedOn,
      description,
      bookUnit: basis.bookUnit,
      postings,
      relatedEntryId: intent.type === 'refund' ? intent.relatedEntryId : null,
      intent,
      unmeasuredFx: [],
      unmeasuredUf: [],
    },
    basis: {
      positions: basis.accounts.map(({ accountId, version }) => ({ accountId, version })),
      refunded: basis.refundOf?.refunded ?? null,
    },
  }
}
