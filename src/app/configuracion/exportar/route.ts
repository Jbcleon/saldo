import { type NextRequest, NextResponse } from 'next/server'
import { runtimeOf } from '@/infrastructure/runtime'
import { PRIVATE_CACHE_CONTROL } from '@/infrastructure/supabase/client'
import { authenticatedClient } from '../../_auth/server'

export async function POST(request: NextRequest) {
  const runtime = runtimeOf(process.env)
  const headers = { 'Cache-Control': PRIVATE_CACHE_CONTROL, 'X-Content-Type-Options': 'nosniff' }
  if (runtime.mode !== 'private' || request.headers.get('origin') !== runtime.appOrigin)
    return new NextResponse('Solicitud no válida', { status: 403, headers })
  const client = await authenticatedClient()
  const { data: level, error: levelError } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (levelError || level?.currentLevel !== 'aal2')
    return new NextResponse('Verifica tu segundo factor antes de exportar.', { status: 403, headers })
  const { data, error } = await client.rpc('export_space', { request: {} })
  if (error) return new NextResponse('No fue posible exportar. Inténtalo nuevamente.', { status: 503, headers })
  return new NextResponse(JSON.stringify(data), {
    headers: {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="saldo-exportacion.json"',
    },
  })
}
