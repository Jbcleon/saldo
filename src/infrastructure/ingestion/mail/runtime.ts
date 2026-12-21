import { Client } from 'pg'
import { requireFinancialDeployment } from '@/infrastructure/deployment'
import { runtimeOf } from '@/infrastructure/runtime'
import { OutlookAuthorizationError, type OutlookConfiguration } from './authorization'
import type { MailSqlClient } from './jobs'
import type { VerifiedMailSession } from './session'
import { PostgresOutlookStore } from './store'

type Environment = Readonly<Record<string, string | undefined>>
export function outlookEnabled(env: Environment): boolean {
  const value = env.SALDO_OUTLOOK_CONNECTION
  if (value !== undefined && value !== 'enabled') throw new Error('Configuración de Outlook inválida')
  return value === 'enabled'
}

/** Origen canónico de Saldo y credencial dedicada al mismo proyecto; nunca claves administrativas. */
export function outlookRuntime(env: Environment) {
  if (!outlookEnabled(env)) throw new OutlookAuthorizationError('unavailable')
  requireFinancialDeployment(env)
  const runtime = runtimeOf(env)
  if (runtime.mode !== 'private') throw new OutlookAuthorizationError('unavailable')
  const project = new URL(runtime.supabaseUrl).hostname.split('.')[0]
  const database = URL.canParse(env.SALDO_OUTLOOK_DATABASE_URL ?? '')
    ? new URL(env.SALDO_OUTLOOK_DATABASE_URL ?? '')
    : null
  const ca = env.SALDO_SUPABASE_DATABASE_CA ?? env.SALDO_OUTLOOK_DATABASE_CA ?? ''
  const clientId = env.SALDO_OUTLOOK_CLIENT_ID ?? '',
    clientSecret = env.SALDO_OUTLOOK_CLIENT_SECRET ?? ''
  if (
    database?.protocol !== 'postgresql:' ||
    database.username !== `saldo_mail_web.${project}` ||
    !database.password ||
    !/^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(database.hostname) ||
    database.port !== '5432' ||
    database.pathname !== '/postgres' ||
    database.search ||
    database.hash ||
    !ca.startsWith('-----BEGIN CERTIFICATE-----') ||
    !/^[0-9a-f-]{36}$/.test(clientId) ||
    clientSecret.length < 16 ||
    clientSecret.length > 4096
  )
    throw new OutlookAuthorizationError('unavailable')
  const authorization: OutlookConfiguration = {
    clientId,
    clientSecret,
    callback: `${runtime.appOrigin}/fuentes/outlook/retorno`,
  }
  return { authorization, databaseUrl: database.href, ca }
}

/** El cierre ocurre incluso al fallar; ningún error de conexión/SQL sale con credenciales hacia Next. */
export async function withOutlookStore<T>(
  env: Environment,
  session: VerifiedMailSession,
  run: (store: PostgresOutlookStore, config: OutlookConfiguration, db: MailSqlClient) => Promise<T>,
): Promise<T> {
  const config = outlookRuntime(env)
  const db = new Client({
    connectionString: config.databaseUrl,
    ssl: { ca: config.ca, rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
    statement_timeout: 10000,
    query_timeout: 12000,
    application_name: 'saldo-outlook-web',
  })
  try {
    await db.connect()
    return await run(new PostgresOutlookStore(db, session), config.authorization, db)
  } catch (error) {
    if (error instanceof OutlookAuthorizationError) throw error
    throw new OutlookAuthorizationError('unavailable')
  } finally {
    await db.end().catch(() => {})
  }
}
