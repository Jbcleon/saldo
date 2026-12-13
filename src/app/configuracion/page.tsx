import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { parseTheme, THEME_COOKIE } from '@/components/shell/theme'
import { ThemeSwitch } from '@/components/shell/theme-switch'
import { PageHeader, Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'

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
        <Notice title="El resto de los ajustes aún no está disponible">
          Moneda, categorías, privacidad, seguridad, respaldo y exportación llegarán en próximas versiones.
        </Notice>
      </div>
    </>
  )
}
