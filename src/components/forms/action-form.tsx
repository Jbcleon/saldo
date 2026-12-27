'use client'

import { CircleAlert, CircleCheck, CircleHelp } from 'lucide-react'
import Link from 'next/link'
import { type FormEvent, type ReactNode, startTransition, useActionState, useEffect, useRef, useState } from 'react'
import { buttonStyles } from '../ui/button'
import { cn } from '../ui/cn'
import { type FormState, IDLE } from './state'

const ICON = { done: CircleCheck, error: CircleAlert, unknown: CircleHelp } as const

/**
 * Formulario con una acción de servidor. Conserva lo escrito y la clave de idempotencia mientras no haya una respuesta
 * de éxito, para que reintentar tras un resultado desconocido no duplique.
 */
export function ActionForm({
  action,
  submitLabel,
  variant = 'primary',
  reference,
  className,
  onReset,
  successDurationMs,
  children,
  secondaryAction,
}: {
  action: (previous: FormState, form: FormData) => Promise<FormState>
  submitLabel: string
  variant?: 'primary' | 'secondary'
  /** Clave inicial generada en el servidor. Se omite en comandos que no la usan. */
  reference?: string
  className?: string
  onReset?: () => void
  successDurationMs?: number
  children?: ReactNode
  secondaryAction?: ReactNode
}) {
  const [state, dispatch, pending] = useActionState(action, IDLE)
  const [key, setKey] = useState(reference)
  const [expiredSuccess, setExpiredSuccess] = useState<FormState | null>(null)
  const form = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (state.status !== 'done') return
    form.current?.reset()
    setKey((current) => (current === undefined ? current : crypto.randomUUID()))
  }, [state])

  useEffect(() => {
    if (state.status !== 'done' || state.href || successDurationMs === undefined) return
    const timeout = setTimeout(() => setExpiredSuccess(state), successDurationMs)
    return () => clearTimeout(timeout)
  }, [state, successDurationMs])

  // Enviado así, React no vacía el formulario cuando la acción responde con un error.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    // Un diálogo del pie puede tener su propio formulario en un portal.
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    startTransition(() => dispatch(data))
  }

  const Icon = state.status === 'idle' ? null : ICON[state.status]
  return (
    <form ref={form} action={dispatch} onSubmit={onSubmit} onReset={onReset} className={cn('entry-form', className)}>
      {key === undefined ? null : <input type="hidden" name="reference" value={key} />}
      {children}
      <div className={cn('form-actions', secondaryAction && 'flex flex-wrap items-center gap-2')}>
        <button type="submit" disabled={pending} className={buttonStyles({ variant })}>
          {pending ? 'Guardando…' : submitLabel}
        </button>
        {secondaryAction}
      </div>
      <div aria-live="polite" className="form-result">
        {state.status !== 'idle' && state !== expiredSuccess && Icon && !pending ? (
          <p className={cn('notice', state.status !== 'done' && 'notice-warning')}>
            <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            <span className="min-w-0">
              {state.message}
              {(state.status === 'done' || state.status === 'error') && state.href ? (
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
