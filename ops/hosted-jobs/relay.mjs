import { authorize, emptyJobBody, jobOrigin, reply } from './request.mjs'

const PATHS = { backup: '/api/operations/backup', mail: '/api/operations/mail-sync' }
/** kind se fija en el módulo Edge, nunca en URL, headers o cuerpo del caller. */
export async function relayJob(request, env, kind, send = fetch) {
  if (env.SALDO_HOSTED_JOBS_ENABLED !== 'approved') return reply(503, 'disabled')
  if (!Object.hasOwn(PATHS, kind)) return reply(503, 'disabled')
  if (!(await authorize(request, env.SALDO_CRON_TRIGGER_SECRET))) return reply(401, 'rejected')
  if (!(await emptyJobBody(request))) return reply(400, 'rejected')
  try {
    const secret = kind === 'backup' ? env.SALDO_BACKUP_JOB_SECRET : env.SALDO_MAIL_JOB_SECRET
    if (
      !/^[A-Za-z0-9_-]{43,128}$/.test(secret ?? '') ||
      secret === env.SALDO_CRON_TRIGGER_SECRET ||
      secret === (kind === 'backup' ? env.SALDO_MAIL_JOB_SECRET : env.SALDO_BACKUP_JOB_SECRET)
    )
      throw Error()
    const url = new URL(PATHS[kind], jobOrigin(env.SALDO_JOB_ORIGIN))
    const result = await send(url, {
      method: 'POST',
      body: '',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(50000),
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/octet-stream' },
    })
    if (!result.ok) return reply(502, 'failed')
    // El destino tiene que acreditar que terminó el turno; HTTP200/202 solo no prueba ejecución.
    const reader = result.body?.getReader()
    if (!reader) throw Error()
    const bytes = []
    try {
      for (;;) {
        const p = await reader.read()
        if (p.done) break
        if (bytes.length + p.value.length > 128) throw Error()
        bytes.push(...p.value)
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    const data = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)))
    if (!['completed', 'deferred'].includes(data.state)) throw Error()
    return reply(200, data.state)
  } catch {
    return reply(502, 'failed')
  }
}
