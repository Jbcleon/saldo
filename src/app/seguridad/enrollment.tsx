'use client'

import Image from 'next/image'
import { useState, useTransition } from 'react'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import type { Enrollment } from './actions'

export function EnrollmentForm({
  enroll,
  verify,
}: {
  enroll: () => Promise<Enrollment>
  verify: React.ComponentProps<typeof ActionForm>['action']
}) {
  const [state, setState] = useState<Enrollment>({ status: 'idle' })
  const [pending, start] = useTransition()
  if (state.status === 'ready')
    return (
      <div className="space-y-4 max-w-xl">
        <p>Escanea el código con tu aplicación autenticadora. También puedes copiar la clave e ingresarla allí.</p>
        <Image
          unoptimized
          src={state.qr}
          width={200}
          height={200}
          alt="Código para configurar el autenticador de Saldo"
        />
        <p className="break-all">
          <span className="block text-ink-soft">Clave de configuración</span>
          <code>{state.secret}</code>
        </p>
        <p className="text-sm text-ink-soft">
          Guarda tu autenticador y una copia de recuperación en un lugar seguro. Saldo no muestra esta clave después.
        </p>
        <ActionForm action={verify} submitLabel="Verificar y activar">
          <input type="hidden" name="factorId" value={state.factorId} />
          <Field
            label="Código del autenticador"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
          />
        </ActionForm>
      </div>
    )
  return (
    <div className="space-y-4">
      <button
        type="button"
        className={buttonStyles()}
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              setState(await enroll())
            } catch {
              setState({ status: 'error', message: 'No fue posible preparar el autenticador. Inténtalo nuevamente.' })
            }
          })
        }
      >
        {pending ? 'Preparando…' : 'Agregar autenticador'}
      </button>
      <p role="status">{state.status === 'error' ? state.message : ''}</p>
    </div>
  )
}
