export const reply = (status, state) =>
  Response.json(
    { state },
    { status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } },
  )
export async function authorize(request, secret) {
  if (request.method !== 'POST' || new URL(request.url).search) return false
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(secret ?? '')) return false
  const header = request.headers.get('authorization') ?? ''
  if (header.length > 140) return false
  const digest = async (v) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))
  const [a, b] = await Promise.all([digest(header), digest(`Bearer ${secret}`)])
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}
/** Solo cuerpo vacío o {} de pg_net; cuenta bytes reales y cancela entradas sobredimensionadas/lentas. */
export async function emptyJobBody(request, milliseconds = 2000) {
  const reader = request.body?.getReader()
  if (!reader) return true
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Error())
    }, milliseconds)
  })
  const data = []
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), deadline])
      if (part.done) break
      if (data.length + part.value.length > 2) return false
      data.push(...part.value)
    }
    return data.length === 0 || (data.length === 2 && data[0] === 123 && data[1] === 125)
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
export function jobOrigin(raw) {
  const url = URL.canParse(raw ?? '') ? new URL(raw) : null
  if (
    url?.protocol !== 'https:' ||
    url.origin !== raw ||
    !url.hostname.endsWith('.amplify.app') ||
    url.username ||
    url.password
  )
    throw Error()
  return url.origin
}
