import { deadlineFetch, requireTime } from './deadline.mjs'
import { authorize, emptyJobBody, reply } from './request.mjs'
/** Factoría lazy: devuelve el propietario de recursos antes de abrir DB en claim. */
export async function handleJob(request, { enabled, secret, jobFactory, budget = 40000 }) {
  if (enabled !== 'approved' || !Number.isSafeInteger(budget) || budget < 1 || budget > 40000)
    return reply(503, 'disabled')
  if (!(await authorize(request, secret))) return reply(401, 'rejected')
  if (!(await emptyJobBody(request))) return reply(400, 'rejected')
  if (typeof jobFactory !== 'function') return reply(503, 'disabled')
  const deadline = Date.now() + budget
  const signal = AbortSignal.timeout(budget)
  const context = { signal, deadline, send: deadlineFetch({ signal, deadline }) }
  let job, claim, cleanupDeadline
  let response = reply(503, 'failed')
  const cleanupContext = () => {
    cleanupDeadline ??= Date.now() + 2000
    // Cada fase usa hasta1s, dentro del presupuesto total cleanup2s. Reservar tiempo para close.
    const deadline = Math.min(cleanupDeadline, Date.now() + 1000)
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
    return { signal, deadline, send: deadlineFetch({ signal, deadline }) }
  }
  try {
    requireTime(deadline, signal)
    job = await jobFactory(context)
    requireTime(deadline, signal)
    if (!job || ['runChunk', 'claim', 'fail', 'close'].some((method) => typeof job[method] !== 'function'))
      throw Error()
    claim = await job.claim(context)
    requireTime(deadline, signal)
    if (!claim) response = reply(200, 'deferred')
    else {
      const result = await job.runChunk({ ...context, claim })
      requireTime(deadline, signal)
      if (!['completed', 'deferred'].includes(result?.state)) throw Error()
      response = reply(200, result.state)
    }
  } catch {
    if (claim && typeof job?.fail === 'function') {
      const cleanup = cleanupContext()
      try {
        requireTime(cleanup.deadline, cleanup.signal)
        await job.fail(claim, cleanup)
        requireTime(cleanup.deadline, cleanup.signal)
      } catch {
        /* No liberar lease de resultado incierto; debe vencer en servidor. */
      }
    }
  } finally {
    // También cuando claim es null, falla o expira el deadline tras obtener el objeto lazy.
    if (typeof job?.close === 'function') {
      const cleanup = cleanupContext()
      try {
        // close debe cerrar/destruir recursos incluso si recibe una señal ya abortada; no ejecuta SQL financiero.
        await job.close(cleanup)
        requireTime(cleanup.deadline, cleanup.signal)
      } catch {
        response = reply(503, 'failed')
      }
    }
  }
  return response
}
