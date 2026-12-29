'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef, useState } from 'react'
import { type FormState, IDLE } from '@/components/forms/state'
import { buttonStyles } from '@/components/ui/button'
import { outlookSyncProgress, reviewOutlookDetections, syncOutlookNow } from './actions'

import { outlookResult, waitForOutlook } from './sync-progress'

export function OutlookSync() {
  const router = useRouter()
  const [ready, setReady] = useState(0)
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  const [state, sync, pending] = useActionState(async (): Promise<FormState> => {
    const signal = lifetime.current?.signal
    setReady(0)
    try {
      const request = await syncOutlookNow()
      if (request.status === 'error') return request
      if (signal?.aborted) return IDLE

      const scheduledAt = Date.now()
      const first = await reviewOutlookDetections()
      if (signal?.aborted) return IDLE
      if (first.status === 'error') {
        router.refresh()
        return first
      }
      setReady(first.received)

      const scan = await waitForOutlook(request.progress, outlookSyncProgress, signal, scheduledAt)
      if (signal?.aborted) return IDLE

      let received = first.received
      let hasMore = first.hasMore
      if (scan.detected !== request.progress.detected) {
        const second = await reviewOutlookDetections()
        if (second.status === 'error') {
          router.refresh()
          return received > 0 ? outlookResult(received, second.message) : second
        }
        received += second.received
        hasMore = second.hasMore
      }
      router.refresh()
      const following =
        scan.state === 'failed'
          ? 'Outlook encontró un problema al revisar el buzón. Puedes reintentar.'
          : scan.state === 'waiting'
            ? 'La revisión de Outlook sigue en curso.'
            : hasMore
              ? 'Quedan avisos por revisar. Puedes volver a sincronizar.'
              : ''
      return outlookResult(received, following)
    } catch {
      return { status: 'error', message: 'No se pudo consultar la revisión. Intenta sincronizar nuevamente.' }
    }
  }, IDLE)

  return (
    <form action={sync} className="entry-form">
      <p className="text-ink-soft text-sm">Saldo revisa el correo automáticamente.</p>
      <div className="form-actions">
        <button type="submit" disabled={pending} className={buttonStyles({ variant: 'primary' })}>
          {pending ? 'Sincronizando…' : 'Sincronizar ahora'}
        </button>
      </div>
      <div role="status" className="form-result">
        {pending ? (
          <p className="field-hint">
            {ready > 0 ? (
              <>
                <Link href="#por-confirmar" className="text-brand underline underline-offset-4">
                  Ya hay movimientos por confirmar.
                </Link>{' '}
                Outlook sigue revisando el buzón.
              </>
            ) : (
              'Sincronización solicitada. El resultado aparecerá aquí.'
            )}
          </p>
        ) : state.status !== 'idle' ? (
          <p className={state.status === 'done' ? 'notice' : 'notice notice-warning'}>
            <span>
              {state.message}
              {state.status === 'done' && state.href ? (
                <Link href={state.href} className="block text-brand underline underline-offset-4">
                  {state.linkLabel}
                </Link>
              ) : null}
            </span>
          </p>
        ) : null}
      </div>
    </form>
  )
}
