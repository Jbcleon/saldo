import { LogOut } from 'lucide-react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Field, Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { deploymentOf } from '@/infrastructure/deployment'
import { runtimeOf } from '@/infrastructure/runtime'
import { authOnlyClient } from '../_auth/server'
import { signOutCurrent } from '../entrar/actions'
import { verifyFactor } from '../seguridad/actions'

export const metadata: Metadata = { title: 'Verificar acceso' }
export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ continuar?: string }> }) {
  const continueToPassword = (await searchParams).continuar === 'clave' && deploymentOf(process.env).accountLifecycle
  if (runtimeOf(process.env).mode !== 'private') notFound()
  const client = await authOnlyClient()
  const { data, error } = await client.auth.mfa.listFactors()
  if (error || !data) throw new Error('No fue posible consultar los autenticadores')
  if (!data.totp.length) redirect(continueToPassword ? '/seguridad?continuar=clave' : '/seguridad')
  return (
    <>
      <PageHeader
        title="Verificar acceso"
        lead="Usa el código vigente de tu autenticador. Si configuraste más de uno, puedes elegir el que tengas a mano."
      />
      <ActionForm action={verifyFactor} submitLabel="Verificar acceso" className="auth-form">
        {continueToPassword ? <input type="hidden" name="continueTo" value="password" /> : null}
        {data.totp.length === 1 ? (
          <input type="hidden" name="factorId" value={data.totp[0]?.id} />
        ) : (
          <Select label="Autenticador" name="factorId">
            {data.totp.map((f) => (
              <option key={f.id} value={f.id}>
                {f.friendly_name ?? 'Autenticador'}
              </option>
            ))}
          </Select>
        )}
        <Field
          label="Código del autenticador"
          name="code"
          hint="Abre tu aplicación autenticadora y pega o escribe el código de 6 dígitos de Saldo."
          inputMode="numeric"
          spellCheck={false}
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
        />
      </ActionForm>
      <div className="access-alternative">
        <p className="text-sm text-ink-soft">
          ¿No tienes acceso al autenticador? Solicita la recuperación al administrador de este entorno.
        </p>
        <form action={signOutCurrent}>
          <button type="submit" className={buttonStyles({ variant: 'quiet' })}>
            <LogOut aria-hidden="true" className="size-4" /> Cerrar esta sesión
          </button>
        </form>
      </div>
    </>
  )
}
