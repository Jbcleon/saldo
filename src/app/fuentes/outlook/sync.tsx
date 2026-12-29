'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef } from 'react'
import { type FormState, IDLE } from '@/components/forms/state'
import { buttonStyles } from '@/components/ui/button'
import { outlookSyncRevision, reviewOutlookDetections, syncOutlookNow } from './actions'

const CHECK_INTERVAL_MS = 12_000
const MAX_CHECKS = 8

export function OutlookSync() {
  const router = useRouter()
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  const [state, sync, pending] = useActionState(async (): Promise<FormState> => {
    const signal = lifetime.current?.signal
    try {
      const request = await syncOutlookNow()
      if (request.status === 'error') return request

      // El trabajo vive en el servidor. Solo consultamos su revisión mientras esta pantalla está abierta.
      let completed = false
      for (let check = 0; check < MAX_CHECKS; check++) {
        await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS))
        if (signal?.aborted) return IDLE
        const revision = await outlookSyncRevision()
        if (revision && (!request.lastSyncedAt || revision > request.lastSyncedAt)) {
          completed = true
          break
        }
      }

      if (signal?.aborted) return IDLE
      const result = await reviewOutlookDetections(completed)
      router.refresh()
      return result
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
          <p className="field-hint">Revisando Outlook. El resultado aparecerá aquí.</p>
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
