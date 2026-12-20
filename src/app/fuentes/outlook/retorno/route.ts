import { type NextRequest, NextResponse } from 'next/server'
import { outlookForm, outlookRelay } from '@/infrastructure/ingestion/mail/form-post'
import { outlookRuntime } from '@/infrastructure/ingestion/mail/runtime'
import { PRIVATE_CACHE_CONTROL } from '@/infrastructure/supabase/client'

export const dynamic = 'force-dynamic'
export async function POST(request: NextRequest) {
  try {
    outlookRuntime(process.env)
    return outlookRelay(await outlookForm(request))
  } catch {
    return new NextResponse('No fue posible completar la conexión. Vuelve a iniciarla desde Saldo.', {
      status: 400,
      headers: { 'Cache-Control': PRIVATE_CACHE_CONTROL, 'Referrer-Policy': 'no-referrer' },
    })
  }
}
