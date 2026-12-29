import type { Metadata } from 'next'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { PageHeader } from '@/components/ui/page-header'
import { requireAccountLifecycle } from '../_auth/lifecycle'
import { requestRecovery } from './actions'

export const metadata: Metadata = { title: 'Recuperar contraseña' }
export default function RecoverPage() {
  requireAccountLifecycle()
  return (
    <>
      <PageHeader
        title="Recupera tu contraseña"
        lead="Solicita las instrucciones por correo. Después necesitarás tu autenticador para recuperar el acceso."
      />
      <ActionForm action={requestRecovery} submitLabel="Enviar instrucciones" className="auth-form">
        <Field label="Correo electrónico" name="email" type="email" autoComplete="username" maxLength={254} required />
      </ActionForm>
      <p className="mt-6 text-ink-soft">
        Necesitarás tu autenticador. Si perdiste todos tus factores, solicita recuperación administrada; el correo no
        elimina el MFA.
      </p>
    </>
  )
}
