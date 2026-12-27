import { ChevronRight, Database, type LucideIcon, Monitor, ShieldCheck } from 'lucide-react'
import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { ActionForm } from '@/components/forms/action-form'
import { parseTheme, THEME_COOKIE } from '@/components/shell/theme'
import { ThemeSwitch } from '@/components/shell/theme-switch'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { PageHeader } from '@/components/ui/page-header'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { getMode } from '../_data/reader'
import { signOut, signOutCurrent, signOutOthers } from '../entrar/actions'

export const metadata: Metadata = { title: 'Configuración' }

function SettingsGroup({
  id,
  title,
  icon: Icon,
  children,
  footer,
  wide = false,
}: {
  id: string
  title: string
  icon: LucideIcon
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  return (
    <section
      aria-labelledby={id}
      className={`flex min-w-0 flex-col overflow-hidden rounded-xl border border-rule bg-surface ${wide ? 'lg:col-span-2' : ''}`}
    >
      <div className="flex items-center gap-3 border-rule border-b bg-paper px-4 py-3.5 sm:px-5">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-brand" />
        <h2 id={id} className="font-medium text-lg">
          {title}
        </h2>
      </div>
      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <div className="space-y-3">{children}</div>
        {footer ? <div className="mt-auto pt-3">{footer}</div> : null}
      </div>
    </section>
  )
}

function SettingsLink({ href, title, description }: { href: string; title: string; description: string }) {
  return (
    <Link href={href} className="-mx-2 flex min-h-11 items-center gap-3 rounded-lg p-2 hover:bg-paper">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="text-ink-soft text-sm">{description}</p>
      </div>
      <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-brand" />
    </Link>
  )
}

export default async function SettingsPage() {
  const mode = getMode()
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value)
  return (
    <>
      <PageHeader title="Configuración" />
      <div className="grid max-w-5xl gap-5 lg:grid-cols-2">
        {mode === 'private' ? (
          <SettingsGroup
            id="settings-access"
            title="Acceso y seguridad"
            icon={ShieldCheck}
            footer={
              <DetailDialog
                title="Administrar sesiones"
                trigger="Administrar sesiones"
                className={buttonStyles({ variant: 'secondary' })}
              >
                <div className="space-y-5">
                  <form action={signOutCurrent} className="space-y-2">
                    <p className="text-ink-soft text-sm">Salir de Saldo en este dispositivo.</p>
                    <button type="submit" className={buttonStyles()}>
                      Cerrar esta sesión
                    </button>
                  </form>
                  <ActionForm action={signOutOthers} submitLabel="Revocar otras sesiones" variant="secondary">
                    <p className="text-ink-soft text-sm">
                      Mantén abierta esta sesión y cierra el acceso en los demás dispositivos.
                    </p>
                  </ActionForm>
                  <form action={signOut} className="space-y-2">
                    <p className="text-ink-soft text-sm">Vuelve a pedir inicio de sesión en cada dispositivo.</p>
                    <button type="submit" className={buttonStyles()}>
                      Cerrar sesiones en todos los dispositivos
                    </button>
                  </form>
                </div>
              </DetailDialog>
            }
          >
            <SettingsLink
              href="/seguridad"
              title="Seguridad y autenticadores"
              description="Cambia tu contraseña o administra tus verificadores."
            />
          </SettingsGroup>
        ) : null}
        {mode !== 'demo' ? (
          <SettingsGroup
            id="settings-data"
            title="Datos e integraciones"
            icon={Database}
            footer={
              mode === 'private' ? (
                <DetailDialog title="Exportar mis datos" trigger="Exportar mis datos" className={buttonStyles()}>
                  <p className="mb-4 text-sm">
                    La descarga en JSON requiere tu segundo factor. El archivo contiene información financiera y debes
                    guardarlo en un lugar privado porque no está cifrado.
                  </p>
                  <form action="/configuracion/exportar" method="post">
                    <button type="submit" className={buttonStyles({ variant: 'primary' })}>
                      Descargar mis datos
                    </button>
                  </form>
                </DetailDialog>
              ) : null
            }
          >
            <SettingsLink
              href="/configuracion/categorias"
              title="Administrar categorías"
              description="Organiza las categorías que usas para clasificar movimientos."
            />
            {mode === 'private' && outlookEnabled(process.env) ? (
              <SettingsLink
                href="/automatizacion"
                title="Ver estado de Outlook"
                description="Consulta la conexión y los avisos bancarios detectados."
              />
            ) : null}
          </SettingsGroup>
        ) : null}
        <SettingsGroup id="settings-appearance" title="Apariencia" icon={Monitor} wide={mode !== 'local'}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-ink-soft text-sm">Automático sigue el tema de tu dispositivo.</p>
            <ThemeSwitch initial={theme} />
          </div>
        </SettingsGroup>
      </div>
    </>
  )
}
