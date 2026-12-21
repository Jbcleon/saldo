import { type NextRequest, NextResponse } from 'next/server'
import { ACCESS_ROUTES, OPERATIONAL_ROUTES, PUBLIC_ACCESS_ROUTES } from '@/contracts/access-routes'
import { deploymentOf } from '@/infrastructure/deployment'
import { OUTLOOK_RETURN } from '@/infrastructure/ingestion/mail/form-post'
import { runtimeOf } from '@/infrastructure/runtime'
import { needsSecondFactor } from '@/infrastructure/supabase/access'
import { createPrivateClient, PRIVATE_CACHE_CONTROL } from '@/infrastructure/supabase/client'

// Lista exacta: un sufijo de archivo nunca convierte una ruta financiera en pública.
const PUBLIC_ASSETS = new Set(['/manifest.webmanifest', '/icon.svg', '/apple-icon', '/favicon.ico'])

export async function proxy(request: NextRequest) {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private') return NextResponse.next()
  if (request.nextUrl.pathname.startsWith('/_next/static/') || request.nextUrl.pathname === '/_next/image')
    return NextResponse.next()
  const deployment = deploymentOf(process.env)
  // El artefacto de entrega solo contiene el SHA público de main.
  if (request.nextUrl.pathname === '/deployment.json' && ['GET', 'HEAD'].includes(request.method)) {
    const version = NextResponse.next()
    version.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
    return version
  }
  if (deployment.kind !== 'synthetic' && request.nextUrl.pathname.startsWith('/muestras/'))
    return new NextResponse(null, { status: 404, headers: { 'Cache-Control': PRIVATE_CACHE_CONTROL } })
  if (request.method === 'POST' && (OPERATIONAL_ROUTES as readonly string[]).includes(request.nextUrl.pathname)) {
    const operational = NextResponse.next()
    operational.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
    return operational
  }
  const response = NextResponse.next()
  const client = createPrivateClient(runtime, {
    getAll: () => request.cookies.getAll(),
    setAll(changes, headers) {
      for (const { name, value, options } of changes) {
        request.cookies.set(name, value)
        response.cookies.set(name, value, options)
      }
      for (const [key, value] of Object.entries(headers)) response.headers.set(key, value)
    },
  })
  const publicRoute =
    (request.method === 'POST' && request.nextUrl.pathname === OUTLOOK_RETURN) ||
    (PUBLIC_ACCESS_ROUTES as readonly string[]).includes(request.nextUrl.pathname) ||
    PUBLIC_ASSETS.has(request.nextUrl.pathname)
  if (!publicRoute) {
    const { data, error } = await client.auth.getUser()
    if (error || !data.user) {
      const target = new URL('/entrar', runtime.appOrigin)
      const denied = NextResponse.redirect(target, 303)
      for (const cookie of response.cookies.getAll()) denied.cookies.set(cookie)
      denied.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
      return denied
    }
  }
  if (
    !publicRoute &&
    !['/seguridad', '/seguridad/clave', '/verificar', '/comenzar'].includes(request.nextUrl.pathname) &&
    (await needsSecondFactor(client))
  ) {
    const denied = NextResponse.redirect(new URL('/verificar', runtime.appOrigin), 303)
    for (const cookie of response.cookies.getAll()) denied.cookies.set(cookie)
    denied.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
    return denied
  }
  if (
    deployment.kind === 'candidate' &&
    !(ACCESS_ROUTES as readonly string[]).includes(request.nextUrl.pathname) &&
    !PUBLIC_ASSETS.has(request.nextUrl.pathname)
  ) {
    const path = request.nextUrl.pathname
    if (
      ['GET', 'HEAD'].includes(request.method) &&
      !path.startsWith('/api/') &&
      !path.startsWith('/fuentes/outlook/')
    ) {
      const preparing = NextResponse.redirect(new URL('/comenzar', runtime.appOrigin), 303)
      for (const cookie of response.cookies.getAll()) preparing.cookies.set(cookie)
      preparing.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
      return preparing
    }
    return new NextResponse(
      'El entorno personal está en preparación. Su activación requiere la revisión operacional.',
      { status: 503, headers: { 'Cache-Control': PRIVATE_CACHE_CONTROL } },
    )
  }
  // Los cookies refrescados deben llegar al renderizado de esta misma solicitud.
  const next = NextResponse.next({ request })
  for (const cookie of response.cookies.getAll()) next.cookies.set(cookie)
  for (const [key, value] of response.headers) next.headers.set(key, value)
  next.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
  next.headers.set('Pragma', 'no-cache')
  next.headers.set('Expires', '0')
  return next
}

export const config = { matcher: '/:path*' }
