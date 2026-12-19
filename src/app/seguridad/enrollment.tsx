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
  continueToPassword = false,
}: {
  enroll: () => Promise<Enrollment>
  verify: React.ComponentProps<typeof ActionForm>['action']
  continueToPassword?: boolean
}) {
  const [state, setState] = useState<Enrollment>({ status: 'idle' })
  const [pending, start] = useTransition()
  if (state.status === 'ready')
    return (
      <div className="space-y-4 max-w-xl">
        <ol className="list-decimal space-y-2 pl-5">
          <li>En tu aplicación autenticadora, agrega una cuenta mediante código QR.</li>
          <li>Escanea este QR con tu teléfono. Si usas el mismo dispositivo, abre la opción de clave manual.</li>
          <li>Escribe abajo el código de seis dígitos que aparece junto a Saldo para terminar.</li>
        </ol>
        <Image
          unoptimized
          src={state.qr}
          width={200}
          height={200}
          alt="Código para configurar el autenticador de Saldo"
        />
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-brand underline underline-offset-4">
            Ingresar clave manualmente
          </summary>
          <p className="mt-3 break-all">
            <span className="block text-ink-soft">Clave de configuración</span>
            <code>{state.secret}</code>
          </p>
        </details>
        <p className="text-sm text-ink-soft">
          Conserva tu autenticador y la recuperación en un lugar seguro. No compartas este QR ni la clave por chat.
          Saldo no los muestra después de configurar este factor.
        </p>
        <ActionForm action={verify} submitLabel="Verificar y activar" className="auth-form">
          {continueToPassword ? <input type="hidden" name="continueTo" value="password" /> : null}
          <input type="hidden" name="factorId" value={state.factorId} />
          <Field
            label="Código del autenticador"
            name="code"
            inputMode="numeric"
            spellCheck={false}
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
