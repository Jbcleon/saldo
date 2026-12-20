import { createServer, type Server } from 'node:http'
import { expect, test } from '@playwright/test'
import { outlookForm, outlookRelay } from '../../src/infrastructure/ingestion/mail/form-post'

/** Dos sitios locales distintos: reproduce el POST externo sin cookies Lax y el relevo dentro de Saldo. */
test('el retorno POST conserva cookies Lax sin exponer el código en la URL', async ({ page, context }) => {
  const target = createServer()
  const source = createServer()
  const observations: { path: string; session: boolean; origin: string | undefined }[] = []
  const listen = (server: Server) =>
    new Promise<string>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Local test listener')
        resolve(`http://127.0.0.1:${address.port}`)
      })
    })
  const close = (server: Server) =>
    new Promise<void>((resolve, reject) => {
      server.closeAllConnections()
      server.close((error) => (error ? reject(error) : resolve()))
    })
  const targetOrigin = await listen(target),
    sourceOrigin = (await listen(source)).replace('127.0.0.1', 'localhost')
  target.on('request', async (incoming, outgoing) => {
    try {
      const body: Buffer[] = []
      for await (const chunk of incoming) body.push(Buffer.from(chunk))
      const path = incoming.url ?? ''
      observations.push({
        path,
        session: incoming.headers.cookie?.includes('synthetic_session=active') ?? false,
        origin: incoming.headers.origin,
      })
      const form = await outlookForm(
        new Request(`${targetOrigin}${path}`, {
          method: incoming.method ?? 'GET',
          headers: { 'content-type': incoming.headers['content-type'] ?? '' },
          body: Buffer.concat(body).toString(),
        }),
      )
      if (path === '/fuentes/outlook/retorno') {
        const response = outlookRelay(form)
        outgoing.writeHead(response.status, Object.fromEntries(response.headers))
        outgoing.end(await response.text())
      } else {
        outgoing.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        outgoing.end(
          form.get('code') === 'synthetic-oauth-code' &&
            incoming.headers.origin === targetOrigin &&
            incoming.headers.cookie?.includes('synthetic_session=active')
            ? 'Conexión verificada'
            : 'Error',
        )
      }
    } catch {
      outgoing.writeHead(400)
      outgoing.end('Retorno inválido')
    }
  })
  source.on('request', (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(
      `<form method="post" action="${targetOrigin}/fuentes/outlook/retorno"><input name="code" value="synthetic-oauth-code" type="hidden"><input name="state" value="${'s'.repeat(43)}" type="hidden"><button>Autorizar fuente sintética</button></form>`,
    )
  })
  try {
    await context.addCookies([
      { name: 'synthetic_session', value: 'active', url: targetOrigin, httpOnly: true, sameSite: 'Lax' },
    ])
    await page.goto(sourceOrigin)
    await page.getByRole('button', { name: 'Autorizar fuente sintética' }).click()
    await expect(page.getByText('Conexión verificada', { exact: true })).toBeVisible()
    expect(observations).toEqual([
      { path: '/fuentes/outlook/retorno', session: false, origin: sourceOrigin },
      { path: '/fuentes/outlook/completar', session: true, origin: targetOrigin },
    ])
    expect(page.url()).toBe(`${targetOrigin}/fuentes/outlook/completar`)
  } finally {
    await Promise.all([close(target), close(source)])
  }
})
