import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { PageHeader } from '@/components/ui/page-header'
import { requireAccountLifecycle } from '../../_auth/lifecycle'
import { authOnlyClient } from '../../_auth/server'
import { changePassword } from './actions'

export const metadata: Metadata = { title: 'Contraseña' }
export default async function PasswordPage() {
  requireAccountLifecycle()
  const client = await authOnlyClient()
  const { data, error } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (error || !data) throw new Error('No fue posible comprobar la seguridad de la sesión')
  if (data.currentLevel !== 'aal2') {
    if (data.nextLevel === 'aal2') redirect('/verificar?continuar=clave')
    return (
      <>
        <PageHeader title="Protege tu cuenta" lead="Configura tu autenticador antes de establecer la contraseña." />
        <Link href="/seguridad?continuar=clave" className="text-brand underline underline-offset-4">
          Configurar mi autenticador
        </Link>
      </>
    )
  }
  return (
    <>
      <PageHeader title="Tu contraseña" lead="Usa una contraseña única y guárdala en tu gestor de contraseñas." />
      <ActionForm action={changePassword} submitLabel="Guardar contraseña y cerrar sesiones" className="auth-form">
        <Field
          label="Nueva contraseña"
          name="password"
          type="password"
          autoComplete="new-password"
          hint="Usa entre 15 y 128 caracteres. Al guardar se cerrarán las sesiones."
          minLength={15}
          maxLength={128}
          required
        />
        <Field
          label="Repite la contraseña"
          name="confirmation"
          type="password"
          autoComplete="new-password"
          minLength={15}
          maxLength={128}
          required
        />
      </ActionForm>
      <p className="mt-6 text-ink-soft">
        Necesitas una verificación reciente. Se cerrarán las sesiones y volverás a entrar con tu contraseña y
        autenticador.
      </p>
    </>
  )
}
