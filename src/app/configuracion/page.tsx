import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import Link from 'next/link'
import { parseTheme, THEME_COOKIE } from '@/components/shell/theme'
import { ThemeSwitch } from '@/components/shell/theme-switch'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader, Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import { getMode } from '../_data/reader'
import { signOut } from '../entrar/actions'

export const metadata: Metadata = { title: 'Configuración' }

export default async function SettingsPage() {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value)
  return (
    <>
      <PageHeader title="Configuración" lead="Ajusta Saldo a tu forma de usarlo." />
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
            <form action={signOut}>
              <button type="submit" className={buttonStyles({ variant: 'secondary' })}>
                Cerrar sesiones en todos los dispositivos
              </button>
            </form>
          </Section>
        ) : null}
        <Notice title="El resto de los ajustes aún no está disponible">
          Moneda, categorías, privacidad, seguridad, respaldo y exportación llegarán en próximas versiones.
        </Notice>
      </div>
    </>
  )
}
