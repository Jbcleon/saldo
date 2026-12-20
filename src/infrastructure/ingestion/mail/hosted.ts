import { z } from 'zod'
import type { HostedJob, JobContext } from '../../../../ops/hosted-jobs/bff.mjs'
import { requireTime } from '../../../../ops/hosted-jobs/deadline.mjs'
import { externalJobMonitor } from '../../operations/monitor'
import { nativeJobConfig, nativeJobConnection } from '../../operations/native'
import { CATALOG } from '../catalog'
import type { OutlookConfiguration } from './authorization'
import { GraphMailboxClient } from './graph-http'
import { type ClaimedMailJob, MailJobError, PostgresMailWorker } from './jobs'
import { processMailbox } from './worker'

/** Solo se abre después del bearer, con rol de trabajo y lease propios; no utiliza una sesión de usuario falsa. */
export function createLazyMailJob(
  env: Readonly<Record<string, string | undefined>>,
  context: JobContext,
): HostedJob<ClaimedMailJob> {
  let connection: ReturnType<typeof nativeJobConnection> | null = null,
    worker: PostgresMailWorker | null = null
  let monitorUrl = '',
    failure: 'unauthorized' | 'unavailable' = 'unavailable'
  const configuration = (): OutlookConfiguration => ({
    clientId: z.uuid().parse(env.SALDO_OUTLOOK_CLIENT_ID),
    clientSecret: z.string().min(16).max(4096).parse(env.SALDO_OUTLOOK_CLIENT_SECRET),
    callback: `${env.SALDO_APP_ORIGIN}/fuentes/outlook/retorno`,
  })
  return {
    async claim() {
      if (env.SALDO_OUTLOOK_CONNECTION !== 'enabled' || env.SALDO_MAIL_JOBS_ENABLED !== 'approved')
        throw new MailJobError()
      monitorUrl = env.SALDO_MAIL_MONITOR_URL ?? ''
      externalJobMonitor(monitorUrl, context.send)
      const config = nativeJobConfig(env, 'mail')
      connection = nativeJobConnection(config, context)
      await connection.open()
      worker = new PostgresMailWorker(connection)
      return worker.claim()
    },
    async runChunk({ claim, send, deadline, signal }) {
      if (!worker) throw new MailJobError()
      let token: string
      try {
        token = await worker.accessToken(configuration(), send)
      } catch (error) {
        failure = error instanceof MailJobError ? error.reason : 'unavailable'
        throw error
      }
      requireTime(deadline, signal)
      const result = await processMailbox(
        new GraphMailboxClient(claim.folder, async () => token, send),
        worker,
        claim,
        CATALOG.institutions,
        { pages: 25, milliseconds: Math.max(1, Math.min(30000, deadline - Date.now() - 2000)) },
      )
      if (result.state === 'failed') throw new MailJobError()
      await worker.release()
      if (result.state === 'current') await externalJobMonitor(monitorUrl, send)('success')
      return { state: result.state === 'current' ? 'completed' : 'deferred' }
    },
    async fail(_claim, cleanup) {
      // La conexión original rechaza escrituras después de su deadline; un lease incierto vence sin adelantarse.
      await worker?.fail(failure).catch(() => {})
      if (monitorUrl) await externalJobMonitor(monitorUrl, cleanup.send)('failure').catch(() => {})
    },
    async close() {
      await connection?.close()
    },
  }
}
