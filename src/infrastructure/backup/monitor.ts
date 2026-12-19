/** Ping sin contenido financiero; el monitor debe estar fuera del proveedor del runner y de la base. */
export function externalBackupMonitor(endpoint: string, send: typeof fetch = fetch) {
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null
  if (
    url?.protocol !== 'https:' ||
    url.hostname !== 'hc-ping.com' ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[a-f0-9-]{36}$/.test(url.pathname)
  )
    throw new Error('Monitor de respaldo inválido')
  const base = url.href
  return async (event: 'start' | 'success' | 'failure') => {
    const suffix = event === 'success' ? '' : event === 'failure' ? '/fail' : '/start'
    const response = await send(`${base}${suffix}`, {
      method: 'POST',
      body: '',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error('No fue posible notificar al monitor')
  }
}
