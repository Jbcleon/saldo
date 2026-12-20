/** Presupuesto de todo el turno, no un plazo nuevo por petición o por reintento. */
export function requireTime(deadline, signal, now = Date.now()) {
  if (!Number.isFinite(deadline) || now >= deadline || signal?.aborted) throw Error('Operational deadline reached')
  return deadline - now
}
export function deadlineFetch({ deadline, signal, send = fetch }) {
  return async (input, init = {}) => {
    const remaining = requireTime(deadline, signal)
    const signals = [AbortSignal.timeout(remaining)]
    if (signal) signals.push(signal)
    if (init.signal) signals.push(init.signal)
    const combined = AbortSignal.any(signals)
    combined.throwIfAborted()
    const result = await send(input, { ...init, signal: combined })
    combined.throwIfAborted()
    requireTime(deadline, signal)
    return result
  }
}
