import { expect, it } from 'vitest'
import { outlookForm, outlookRelay } from '@/infrastructure/ingestion/mail/form-post'

const state = 's'.repeat(43)
const request = (
  body: string | ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
  url = 'https://saldo.example.test/fuentes/outlook/retorno',
) =>
  new Request(url, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    ...(typeof body === 'string' ? {} : { duplex: 'half' }),
  })
it('conserva solo código y state; no refleja metadatos del proveedor', async () => {
  const form = await outlookForm(
    request(
      new URLSearchParams({ state, code: 'synthetic-code', trace_id: 'omit', error_description: 'omit' }).toString(),
    ),
  )
  expect([...form]).toEqual([
    ['state', state],
    ['code', 'synthetic-code'],
  ])
})
it('normaliza errores sin reflejar su descripción ni dirección', async () => {
  expect([
    ...(await outlookForm(
      request(
        new URLSearchParams({ state, error: 'server_error', error_description: 'synthetic-private-text' }).toString(),
      ),
    )),
  ]).toEqual([
    ['state', state],
    ['error', 'authorization_failed'],
  ])
})
it.each([
  `code=synthetic`,
  `state=${state}`,
  `state=${state}&state=${state}&code=x`,
  `state=${state}&code=x&code=y`,
  `state=${state}&error=x&code=y`,
  `state=${state}&error=`,
])('rechaza campos ambiguos o incompletos sin canjear ni reflejar el cuerpo', async (body) => {
  await expect(outlookForm(request(body))).rejects.toThrow('No fue posible autorizar')
})
it('rechaza datos en query, JSON y un código sobredimensionado', async () => {
  const body = `state=${state}&code=synthetic`
  await expect(
    outlookForm(request(body, {}, 'https://saldo.example.test/fuentes/outlook/retorno?code=synthetic')),
  ).rejects.toThrow()
  await expect(outlookForm(request(body, { 'content-type': 'application/json' }))).rejects.toThrow()
  await expect(outlookForm(request(`state=${state}&code=${'x'.repeat(16385)}`))).rejects.toThrow()
})
it('acota y cancela cuerpos sin Content-Length, antes de acumularlos enteros', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(65537))
    },
    cancel() {
      cancelled = true
    },
  })
  await expect(outlookForm(request(body))).rejects.toThrow()
  expect(cancelled).toBe(true)
})
it('el relevo no permite HTML activo, destinos externos, caché ni scripts sin nonce', async () => {
  const attack = '"><script>alert(1)</script><input value="'
  const response = outlookRelay(new URLSearchParams({ state, code: attack })),
    html = await response.text()
  expect(html).not.toContain(attack)
  expect(html).toContain('&lt;script&gt;')
  expect(html).toContain('method="post" action="/fuentes/outlook/completar"')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(response.headers.get('referrer-policy')).toBe('same-origin')
  const nonce = html.match(/<script nonce="([A-Za-z0-9_-]+)">/)?.[1]
  expect(nonce).toBeTruthy()
  expect(response.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}'`)
  expect(response.headers.get('content-security-policy')).toContain("form-action 'self'")
  expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
})
