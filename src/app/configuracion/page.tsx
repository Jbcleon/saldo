import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import Link from 'next/link'
import { ActionForm } from '@/components/forms/action-form'
import { parseTheme, THEME_COOKIE } from '@/components/shell/theme'
import { ThemeSwitch } from '@/components/shell/theme-switch'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader, Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import { getMode } from '../_data/reader'
import { signOut, signOutCurrent, signOutOthers } from '../entrar/actions'

export const metadata: Metadata = { title: 'Configuración' }

export default async function SettingsPage() {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value)
  return (
    <>
      <PageHeader title="Configuración" />
      <div className="space-y-8">
        <Section title="Apariencia">
          <div className="settings-row">
            <p className="max-w-sm text-ink-soft text-sm">
              El modo claro es la experiencia inicial. Automático sigue el tema de tu dispositivo.
            </p>
            <ThemeSwitch initial={theme} />
          </div>
        </Section>
        {getMode() !== 'demo' ? (
          <Section title="Categorías">
            <Link href="/configuracion/categorias" className={buttonStyles()}>
              Administrar categorías
            </Link>
          </Section>
        ) : null}
        {getMode() === 'private' ? (
          <Section title="Sesión">
            <div className="mb-6 flex flex-wrap gap-4">
              <Link href="/seguridad" className={buttonStyles({ variant: 'secondary' })}>
                Seguridad y autenticadores
              </Link>
              <Link href="/comenzar" className={buttonStyles({ variant: 'secondary' })}>
                Mi espacio financiero
              </Link>
            </div>
            <form action={signOutCurrent} className="mb-4">
              <button type="submit" className={buttonStyles({ variant: 'secondary' })}>
                Cerrar esta sesión
              </button>
            </form>
            <ActionForm action={signOutOthers} submitLabel="Revocar otras sesiones" variant="secondary" />
            <form action={signOut}>
              <button type="submit" className={buttonStyles({ variant: 'secondary' })}>
                Cerrar sesiones en todos los dispositivos
              </button>
            </form>
          </Section>
        ) : null}
        {getMode() === 'private' ? (
          <Section title="Exportar mis datos">
            <p className="mb-4 max-w-xl">
              Descarga tus datos en JSON, sin contraseñas ni identidades de acceso. El archivo contiene información
              financiera y no está cifrado: guárdalo en un lugar privado. La descarga requiere tu segundo factor.
            </p>
            <form action="/configuracion/exportar" method="post">
              <button type="submit" className={buttonStyles({ variant: 'secondary' })}>
                Descargar mis datos
              </button>
            </form>
          </Section>
        ) : null}
        <Notice title="El resto de los ajustes aún no está disponible">
          La eliminación de datos, la recuperación administrada y el respaldo diario externo siguen en preparación. Este
          entorno admite únicamente datos sintéticos.
        </Notice>
      </div>
    </>
  )
}
