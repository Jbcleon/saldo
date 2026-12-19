import type { Metadata } from 'next'
import Link from 'next/link'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { deploymentOf } from '@/infrastructure/deployment'
import { requireAccountLifecycle } from '../_auth/lifecycle'
import { Registration } from './registration'

export const metadata: Metadata = { title: 'Crear cuenta' }
export default function CreateAccountPage() {
  requireAccountLifecycle()
  if (deploymentOf(process.env).publicRegistration)
    return (
      <>
        <PageHeader title="Crea tu cuenta" lead="Tu información financiera en un espacio propio." />
        <Registration siteKey={process.env.SALDO_AUTH_CAPTCHA_SITE_KEY ?? ''} />
      </>
    )
  return (
    <>
      <PageHeader title="Crea tu cuenta" lead="Saldo está disponible mediante invitación." />
      <p className="mb-6 max-w-xl">
        Si recibiste una invitación, verifica tu correo para configurar tu contraseña y autenticador. El registro
        abierto todavía no está habilitado.
      </p>
      <Link href="/confirmar-correo" className={buttonStyles({ variant: 'primary' })}>
        Tengo una invitación
      </Link>
      <p className="mt-6">
        <Link href="/entrar" className="text-brand underline underline-offset-4">
          Ya tengo cuenta
        </Link>
      </p>
    </>
  )
}
