import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { PageHeader } from '@/components/ui/page-header'
import { getMode } from '../_data/reader'
import { signIn } from './actions'

export const metadata: Metadata = { title: 'Iniciar sesión' }

export default function SignInPage() {
  if (getMode() !== 'private') notFound()
  return (
    <>
      <PageHeader
        title="Iniciar sesión"
        lead="Accede a tu espacio privado de prueba. Utiliza únicamente datos sintéticos."
      />
      <ActionForm action={signIn} submitLabel="Entrar" className="auth-form">
        <Field label="Correo de prueba" name="email" type="email" autoComplete="username" maxLength={254} required />
        <Field
          label="Contraseña"
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={1024}
          required
        />
      </ActionForm>
    </>
  )
}
