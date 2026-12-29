import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader, Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import { deploymentOf } from '@/infrastructure/deployment'
import { runtimeOf } from '@/infrastructure/runtime'
import { authOnlyClient } from '../_auth/server'
import { enrollFactor, removeFactor, verifyFactor } from './actions'
import { EnrollmentForm } from './enrollment'

export const metadata: Metadata = { title: 'Seguridad' }
export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ continuar?: string }> }) {
  const deployment = deploymentOf(process.env)
  const continueToPassword = (await searchParams).continuar === 'clave' && deployment.accountLifecycle
  if (runtimeOf(process.env).mode !== 'private') notFound()
  const client = await authOnlyClient()
  const [{ data, error }, level] = await Promise.all([
    client.auth.mfa.listFactors(),
    client.auth.mfa.getAuthenticatorAssuranceLevel(),
  ])
  if (error || level.error || !data || !level.data)
    return <Notice title="No fue posible consultar la seguridad">Recarga e inténtalo nuevamente.</Notice>
  if (level.data.nextLevel === 'aal2' && level.data.currentLevel !== 'aal2')
    redirect(continueToPassword ? '/verificar?continuar=clave' : '/verificar')
  return (
    <>
      <PageHeader title="Seguridad">
        {deployment.kind === 'candidate' ? (
          <Link href="/comenzar" className={buttonStyles({ variant: 'secondary' })}>
            Volver a mi acceso
          </Link>
        ) : null}
      </PageHeader>
      <div className="space-y-8">
        <Section title="Autenticadores">
          <p className="mb-4 max-w-xl">
            {data.totp.some((factor) => factor.status === 'verified')
              ? 'Tu autenticador está activo.'
              : 'Agrega un autenticador para proteger tu acceso.'}
          </p>
          {data.totp.filter((factor) => factor.status === 'verified').length === 1 ? (
            <p className="mb-4 text-sm">
              Configura un segundo autenticador en otro dispositivo seguro para conservar el acceso si pierdes el
              primero.
            </p>
          ) : null}
          <EnrollmentForm enroll={enrollFactor} verify={verifyFactor} continueToPassword={continueToPassword} />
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
        {deployment.accountLifecycle && level.data.currentLevel === 'aal2' ? (
          <Section title="Contraseña">
            <Link href="/seguridad/clave" className="text-brand underline underline-offset-4">
              Configurar o cambiar mi contraseña
            </Link>
          </Section>
        ) : null}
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
