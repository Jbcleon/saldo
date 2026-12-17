import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Field, Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { runtimeOf } from '@/infrastructure/runtime'
import { authOnlyClient } from '../_auth/server'
import { signOutCurrent } from '../entrar/actions'
import { verifyFactor } from '../seguridad/actions'

export const metadata: Metadata = { title: 'Verificar acceso' }
export default async function VerifyPage() {
  if (runtimeOf(process.env).mode !== 'private') notFound()
  const client = await authOnlyClient()
  const { data, error } = await client.auth.mfa.listFactors()
  if (error || !data) throw new Error('No fue posible consultar los autenticadores')
  if (!data.totp.length) redirect('/seguridad')
  return (
    <>
      <PageHeader title="Verificar acceso" lead="Ingresa el código de tu aplicación autenticadora." />
      <ActionForm action={verifyFactor} submitLabel="Verificar acceso">
        <Select label="Autenticador" name="factorId">
          {data.totp.map((f) => (
            <option key={f.id} value={f.id}>
              {f.friendly_name ?? 'Autenticador'}
            </option>
          ))}
        </Select>
        <Field
          label="Código del autenticador"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
        />
      </ActionForm>
      <form action={signOutCurrent}>
        <button type="submit" className={buttonStyles({ variant: 'secondary' })}>
          Cerrar esta sesión
        </button>
      </form>
    </>
  )
}
