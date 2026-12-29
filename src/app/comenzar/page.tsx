import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader, Section } from '@/components/ui/page-header'
import { SpaceSchema, UNIT_CODES, UNITS } from '@/contracts'
import { deploymentOf, personalSetupAllowed } from '@/infrastructure/deployment'
import { runtimeOf } from '@/infrastructure/runtime'
import { authOnlyClient } from '../_auth/server'
import { signOutCurrent } from '../entrar/actions'
import { initializeSpace } from './actions'

export const metadata: Metadata = { title: 'Comenzar' }
export default async function StartPage() {
  if (runtimeOf(process.env).mode !== 'private') notFound()
  const candidate = deploymentOf(process.env).kind === 'candidate'
  if (candidate && !personalSetupAllowed(process.env))
    return (
      <PageHeader
        title="Preparando tu espacio"
        lead="La activación estará disponible cuando termine la revisión operacional."
      />
    )
  const client = await authOnlyClient()
  const { data: level, error: levelError } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (levelError || !level) throw new Error('No fue posible comprobar la seguridad de la sesión')
  if (level.currentLevel !== 'aal2' && level.nextLevel === 'aal2') redirect('/verificar')
  const { data, error } = await client.rpc('read_space', { request: {} })
  if (error) throw new Error('No fue posible consultar el espacio')
  const space = SpaceSchema.parse(data)
  if (space.state === 'ready' && candidate)
    return (
      <>
        <PageHeader title="Tu acceso está preparado" />
        <p className="mb-6 max-w-xl text-ink-soft">
          La importación y las operaciones financieras siguen cerradas hasta completar la activación.
        </p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Link href="/seguridad" className="text-brand underline underline-offset-4">
            Ajustes de seguridad
          </Link>
          <form action={signOutCurrent}>
            <button type="submit" className={buttonStyles({ variant: 'quiet' })}>
              Cerrar sesión
            </button>
          </form>
        </div>
      </>
    )
  if (space.state === 'ready')
    return (
      <>
        <PageHeader title="Tu espacio está listo" />
        <div className="space-y-8">
          <Section title="Agrega tus cuentas">
            <p className="mb-4 max-w-xl">
              Crea tu primera cuenta e indica su institución. Puedes declarar un saldo conocido, incluido cero, o
              dejarlo desconocido. No se agregan movimientos de demostración.
            </p>
            <Link className={buttonStyles()} href="/cuentas/nueva">
              Agregar cuenta
            </Link>
          </Section>
          <Section title="Tarjetas y preferencias">
            <p className="mb-4 max-w-xl">
              Al crear una tarjeta puedes configurar su cupo, cierre y vencimiento desde su detalle. Tu moneda principal
              es {space.baseUnit}; la zona horaria es Santiago de Chile.
            </p>
            <div className="flex flex-wrap gap-4">
              <Link className={buttonStyles({ variant: 'secondary' })} href="/configuracion/categorias">
                Revisar categorías
              </Link>
              <Link className={buttonStyles({ variant: 'secondary' })} href="/planificacion">
                Configurar planificación
              </Link>
              <Link className={buttonStyles({ variant: 'secondary' })} href="/">
                Ir al inicio
              </Link>
            </div>
          </Section>
        </div>
      </>
    )
  if (level.currentLevel !== 'aal2')
    return (
      <>
        <PageHeader
          title="Protege tu acceso"
          lead="El siguiente paso es configurar tu autenticador. Después podrás crear tu espacio."
        />
        <ol className="mb-8 max-w-xl list-decimal space-y-3 pl-5 text-ink-soft">
          <li>Abre una aplicación autenticadora que controles en tu teléfono.</li>
          <li>
            En Seguridad, agrega un autenticador y escanea el QR. En el mismo teléfono puedes ingresar la clave
            manualmente.
          </li>
          <li>Confirma el código de seis dígitos. Después podrás elegir la moneda y crear tu espacio.</li>
        </ol>
        <Link href="/seguridad" className={buttonStyles({ variant: 'primary' })}>
          Configurar mi autenticador
        </Link>
      </>
    )
  return (
    <>
      <PageHeader
        title="Comienza desde cero"
        lead={
          deploymentOf(process.env).kind === 'production'
            ? 'Tu espacio financiero, sin movimientos iniciales.'
            : 'Un espacio vacío para probar con datos ficticios.'
        }
      />
      <p className="mb-6 max-w-xl">
        Tu autenticador ya está verificado. La moneda principal queda fija al crear el espacio.
      </p>
      <ActionForm action={initializeSpace} submitLabel="Crear mi espacio vacío" className="auth-form mt-6">
        <Select label="Moneda principal" name="baseUnit" defaultValue="CLP">
          {UNIT_CODES.filter((u) => UNITS[u].kind === 'currency').map((u) => (
            <option key={u}>{u}</option>
          ))}
        </Select>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" name="initialCategories" defaultChecked />
          Crear categorías iniciales que puedo personalizar
        </label>
      </ActionForm>
    </>
  )
}
