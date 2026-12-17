import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { PageHeader, Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import { runtimeOf } from '@/infrastructure/runtime'
import { authOnlyClient } from '../_auth/server'
import { enrollFactor, removeFactor, verifyFactor } from './actions'
import { EnrollmentForm } from './enrollment'

export const metadata: Metadata = { title: 'Seguridad' }
export default async function SecurityPage() {
  if (runtimeOf(process.env).mode !== 'private') notFound()
  const client = await authOnlyClient()
  const [{ data, error }, level] = await Promise.all([
    client.auth.mfa.listFactors(),
    client.auth.mfa.getAuthenticatorAssuranceLevel(),
  ])
  if (error || level.error || !data || !level.data)
    return <Notice title="No fue posible consultar la seguridad">Recarga e inténtalo nuevamente.</Notice>
  if (level.data.nextLevel === 'aal2' && level.data.currentLevel !== 'aal2') redirect('/verificar')
  return (
    <>
      <PageHeader title="Seguridad" />
      <div className="space-y-8">
        <Section title="Autenticadores">
          <p className="mb-4 max-w-xl">
            Protege el acceso con una aplicación autenticadora. Los espacios nuevos requieren este segundo factor.
          </p>
          <EnrollmentForm enroll={enrollFactor} verify={verifyFactor} />
          {data.totp.length > 1 ? (
            <ul className="mt-6 space-y-4">
              {data.totp.map((f) => (
                <li key={f.id}>
                  <ActionForm action={removeFactor} submitLabel="Retirar autenticador" variant="secondary">
                    <p>{f.friendly_name ?? 'Autenticador'}</p>
                    <input type="hidden" name="factorId" value={f.id} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          ) : null}
        </Section>
        <Section title="Recuperar el acceso">
          <p className="max-w-xl">
            Antes de perder acceso, configura un segundo autenticador en otro dispositivo seguro. Si pierdes todos, la
            recuperación requiere comprobar tu identidad con el administrador; una contraseña o un correo por sí solos
            no desactivan la protección.
          </p>
        </Section>
      </div>
    </>
  )
}
