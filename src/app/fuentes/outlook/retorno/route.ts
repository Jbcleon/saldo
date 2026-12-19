import { type NextRequest, NextResponse } from 'next/server'
import { finishOutlookAuthorization } from '@/infrastructure/ingestion/mail/authorization'
import { withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'
import { runtimeOf } from '@/infrastructure/runtime'
import { PRIVATE_CACHE_CONTROL } from '@/infrastructure/supabase/client'
import { authOnlyClient } from '../../../_auth/server'

export const dynamic = 'force-dynamic'
export async function GET(request: NextRequest) {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private') return new NextResponse(null, { status: 404 })
  const client = await authOnlyClient()
  let result = 'error'
  try {
    const session = await verifiedMailSession(client)
    await withOutlookStore(process.env, session, (store, config) =>
      finishOutlookAuthorization(config, request.nextUrl.searchParams, store),
    )
    result = 'conectado'
  } catch {
    /* No registrar códigos, tokens ni mensajes del proveedor. */
  }
  const response = NextResponse.redirect(new URL(`/automatizacion?outlook=${result}`, runtime.appOrigin), 303)
  response.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}
