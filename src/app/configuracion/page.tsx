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
      <PageHeader title="Configuración" />
      <div className="space-y-8">
        <Section title="Apariencia">
          <p className="mb-3 text-ink-soft text-sm">Automático sigue el tema de tu dispositivo.</p>
          <ThemeSwitch initial={theme} />
        </Section>
        <Notice title="El resto de los ajustes aún no está disponible">
          Moneda, categorías, privacidad, seguridad, respaldo y exportación llegarán en próximas versiones.
        </Notice>
      </div>
    </>
  )
}
