import { afterEach, expect, it, vi } from 'vitest'
import { nativeJobConfig, nativeJobConnection } from '@/infrastructure/operations/native'

const state = vi.hoisted(() => ({
  queries: [] as string[],
  closed: 0,
  aborted: false,
  configuration: {} as Record<string, unknown>,
}))
vi.mock('pg', () => ({
  Client: class {
    constructor(configuration: Record<string, unknown>) {
      state.configuration = configuration
    }
    on() {}
    async connect() {}
    async end() {
      state.closed++
    }
    async query(text: string) {
      state.queries.push(text)
      if (state.aborted && text.startsWith('set ')) throw Error('synthetic aborted transaction')
      if (text === 'rollback') state.aborted = false
      return { rows: [] }
    }
  },
}))
afterEach(() => {
  state.queries = []
  state.closed = 0
  state.aborted = false
  vi.clearAllMocks()
})
const config = {
  host: 'aws-0-us-east-2.pooler.supabase.com',
  port: 5432 as const,
  database: 'postgres' as const,
  user: 'saldo_mail_worker.fixtureproject',
  password: 'synthetic-'.repeat(4),
  ca: `-----BEGIN CERTIFICATE-----\n${'synthetic'.repeat(20)}`,
  namespace: 'personal' as const,
}
const env = {
  SALDO_DATA_MODE: 'private',
  SALDO_DEPLOYMENT_KIND: 'production',
  SALDO_PRODUCTION_AUTHORIZATION: 'approved',
  SALDO_SUPABASE_URL: 'https://fixtureproject.supabase.co',
  SALDO_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  SALDO_APP_ORIGIN: 'https://personal.example.test',
  SALDO_PREVIEW_APP_ORIGIN: 'https://preview.example.test',
  SALDO_PREVIEW_SUPABASE_URL: 'https://previewproject.supabase.co',
  SALDO_OUTLOOK_WORKER_DATABASE_CONFIG: JSON.stringify(config),
}
it('credencial nativa solo del proyecto personal y del rol exacto', () => {
  expect(nativeJobConfig(env, 'mail').user).toBe(config.user)
  expect(() =>
    nativeJobConfig(
      { ...env, SALDO_OUTLOOK_WORKER_DATABASE_CONFIG: JSON.stringify({ ...config, user: 'postgres.fixtureproject' }) },
      'mail',
    ),
  ).toThrow()
  expect(() =>
    nativeJobConfig(
      {
        ...env,
        SALDO_OUTLOOK_WORKER_DATABASE_CONFIG: JSON.stringify({ ...config, user: 'saldo_mail_worker.previewproject' }),
      },
      'mail',
    ),
  ).toThrow()
  expect(() => nativeJobConfig({ ...env, SALDO_DEPLOYMENT_KIND: 'candidate' }, 'mail')).toThrow()
})
it('TLS siempre verificado y rollback posible después de error sin intentar SET dentro de transacción abortada', async () => {
  const connection = nativeJobConnection(config, {
    deadline: Date.now() + 10000,
    signal: new AbortController().signal,
    send: fetch,
  })
  await connection.open()
  await connection.query('begin')
  state.aborted = true
  await connection.query('rollback')
  expect(state.queries.at(-1)).toBe('rollback')
  expect(state.aborted).toBe(false)
  expect(state.configuration.ssl).toMatchObject({ rejectUnauthorized: true, servername: config.host })
  expect(state.configuration.statement_timeout).toBe(1000)
  await connection.close()
})
it('abort y finally comparten un único cierre, sin dejar un cliente en background', async () => {
  const controller = new AbortController()
  const connection = nativeJobConnection(config, {
    deadline: Date.now() + 10000,
    signal: controller.signal,
    send: fetch,
  })
  await connection.open()
  controller.abort()
  await connection.close()
  expect(state.closed).toBe(1)
  await expect(connection.query('select 1')).rejects.toThrow()
})
