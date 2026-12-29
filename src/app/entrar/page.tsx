import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { PageHeader } from '@/components/ui/page-header'
import { deploymentOf } from '@/infrastructure/deployment'
import { getMode } from '../_data/reader'
import { signIn } from './actions'

export const metadata: Metadata = { title: 'Iniciar sesión' }

export default function SignInPage() {
  if (getMode() !== 'private') notFound()
  const deployment = deploymentOf(process.env)
  const personal = deployment.kind === 'production'
  return (
    <>
      <PageHeader
        title="Iniciar sesión"
        lead={
          personal
            ? 'Accede a tu espacio financiero personal.'
            : 'Accede a tu espacio privado de prueba. Utiliza únicamente datos sintéticos.'
        }
      />
      <ActionForm action={signIn} submitLabel="Entrar" className="auth-form">
        <Field
          label={personal ? 'Correo electrónico' : 'Correo de prueba'}
          name="email"
          type="email"
          autoComplete="username"
          maxLength={254}
          required
        />
        <Field
          label="Contraseña"
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={1024}
          required
        />
      </ActionForm>
      {deployment.accountLifecycle ? (
        <nav aria-label="Acceso a la cuenta" className="mt-6 flex flex-wrap gap-6">
          <Link href="/crear-cuenta" className="text-brand underline underline-offset-4">
            {deployment.publicRegistration ? 'Crear cuenta' : 'Tengo una invitación'}
          </Link>
          <Link href="/recuperar" className="text-brand underline underline-offset-4">
            Olvidé mi contraseña
          </Link>
        </nav>
      ) : null}
    </>
  )
}
