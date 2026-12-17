import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader, Section } from '@/components/ui/page-header'
import { SpaceSchema, UNIT_CODES, UNITS } from '@/contracts'
import { runtimeOf } from '@/infrastructure/runtime'
import { authOnlyClient } from '../_auth/server'
import { initializeSpace } from './actions'

export const metadata: Metadata = { title: 'Comenzar' }
export default async function StartPage() {
  if (runtimeOf(process.env).mode !== 'private') notFound()
  const client = await authOnlyClient()
  const { data, error } = await client.rpc('read_space', { request: {} })
  if (error) throw new Error('No fue posible consultar el espacio')
  const space = SpaceSchema.parse(data)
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
  return (
    <>
      <PageHeader title="Comienza desde cero" lead="Un espacio vacío para probar con datos ficticios." />
      <p className="mb-6 max-w-xl">
        Activa primero un autenticador desde Seguridad. La moneda principal se fija al iniciar el espacio; las cuentas
        pueden usar otras monedas.
      </p>
      <Link href="/seguridad" className={buttonStyles({ variant: 'secondary' })}>
        Configurar seguridad
      </Link>
      <ActionForm action={initializeSpace} submitLabel="Crear mi espacio vacío" className="mt-6">
        <Select label="Moneda principal" name="baseUnit" defaultValue="CLP">
          {UNIT_CODES.filter((u) => UNITS[u].kind === 'currency').map((u) => (
            <option key={u}>{u}</option>
          ))}
        </Select>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" name="initialCategories" defaultChecked />
          Crear categorías iniciales que puedo personalizar
        </label>
        <p className="text-sm text-ink-soft">Zona horaria: Santiago de Chile. No se conectan bancos ni correos.</p>
      </ActionForm>
    </>
  )
}
