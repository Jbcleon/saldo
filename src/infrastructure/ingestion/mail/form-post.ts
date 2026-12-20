import { randomBytes } from 'node:crypto'
import { OutlookAuthorizationError } from './authorization'

export const OUTLOOK_RETURN = '/fuentes/outlook/retorno'
export const OUTLOOK_COMPLETE = '/fuentes/outlook/completar'
const MAX_BYTES = 65536

/** Ni la URL ni un cuerpo ilimitado sirven como retorno de autorización. */
export async function outlookForm(request: Request): Promise<URLSearchParams> {
  if (
    request.method !== 'POST' ||
    new URL(request.url).search ||
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' ||
    Number(request.headers.get('content-length') ?? 0) > MAX_BYTES
  )
    throw new OutlookAuthorizationError('invalid')
  const reader = request.body?.getReader()
  if (!reader) throw new OutlookAuthorizationError('invalid')
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > MAX_BYTES) {
        await reader.cancel()
        throw new OutlookAuthorizationError('invalid')
      }
      parts.push(part.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  const form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const state = form.get('state'),
    code = form.get('code'),
    error = form.get('error')
  if (
    !state ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    form.getAll('state').length !== 1 ||
    (error === null
      ? !code || code.length > 16384 || form.getAll('code').length !== 1
      : error.length < 1 || error.length > 128 || form.getAll('error').length !== 1 || code !== null)
  )
    throw new OutlookAuthorizationError('invalid')
  // No reflejar descripciones, direcciones ni otros metadatos de errores del proveedor.
  return new URLSearchParams(
    error === null ? { state, code: code as string } : { state, error: 'authorization_failed' },
  )
}
const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/**
 * Microsoft devuelve POST entre sitios: la cookie de sesión Lax no viaja en ese primer salto.
 * Este relevo vuelve a hacer POST dentro de Saldo; allí se exige Auth, AAL2 y el state de un solo uso.
 * No consume ni canjea códigos, no introduce cookies más permisivas y no pone secretos en la URL.
 */
export function outlookRelay(form: URLSearchParams): Response {
  const nonce = randomBytes(24).toString('base64url')
  const fields = ['state', 'code', 'error']
    .filter((name) => form.has(name))
    .map((name) => {
      const value = form.get(name) ?? ''
      return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`
    })
    .join('')
  return new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Conectando Outlook | Saldo</title></head><body><form id="outlook-return" method="post" action="${OUTLOOK_COMPLETE}">${fields}<noscript><button type="submit">Continuar con Outlook</button></noscript></form><script nonce="${nonce}">document.getElementById('outlook-return').submit()</script></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store, max-age=0',
        'Referrer-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  )
}
