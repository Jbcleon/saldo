import type { Metadata } from 'next'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { PageHeader } from '@/components/ui/page-header'
import { requireAccountLifecycle } from '../_auth/lifecycle'
import { confirmEmail } from './actions'

export const metadata: Metadata = { title: 'Verificar correo' }
export default async function ConfirmEmailPage({ searchParams }: { searchParams: Promise<{ tipo?: string }> }) {
  requireAccountLifecycle()
  const type = (await searchParams).tipo
  const purpose = type === 'recovery' ? 'recovery' : type === 'signup' ? 'signup' : 'invite'
  return (
    <>
      <PageHeader title="Verifica tu correo" lead="Introduce el código del mensaje de Saldo. No lo compartas." />
      <ActionForm action={confirmEmail} submitLabel="Verificar correo" className="auth-form">
        <input type="hidden" name="purpose" value={purpose} />
        <Field label="Correo electrónico" name="email" type="email" autoComplete="username" maxLength={254} required />
        <Field
          label="Código del correo"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6,10}"
          minLength={6}
          maxLength={10}
          required
        />
      </ActionForm>
      <p className="mt-6 text-ink-soft">
        {purpose === 'recovery'
          ? 'Después verifica tu autenticador para recuperar el acceso.'
          : 'Después configura o verifica tu autenticador para preparar tu espacio.'}
      </p>
    </>
  )
}
