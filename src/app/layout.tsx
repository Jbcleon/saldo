import { GeistSans } from 'geist/font/sans'
import { FlaskConical } from 'lucide-react'
import type { Metadata, Viewport } from 'next'
import { cookies } from 'next/headers'
import type { ReactNode } from 'react'
import { Shell } from '@/components/shell/shell'
import { parseTheme, THEME_COOKIE, themeColors } from '@/components/shell/theme'
import { ThemeColor } from '@/components/shell/theme-color'
import { deploymentOf } from '@/infrastructure/deployment'
import { getMode } from './_data/reader'
import './globals.css'

export const metadata: Metadata = {
  title: { default: 'Saldo', template: '%s | Saldo' },
  description: 'Tu dinero, en perspectiva.',
  appleWebApp: { capable: true, title: 'Saldo' },
  formatDetection: { telephone: false },
  robots: { index: false, follow: false },
}

const readTheme = async () => parseTheme((await cookies()).get(THEME_COOKIE)?.value)

/** La barra del sistema acompaña al tema elegido, o al del dispositivo en "Automático". */
export async function generateViewport(): Promise<Viewport> {
  const theme = await readTheme()
  return {
    viewportFit: 'cover',
    themeColor: themeColors(theme),
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Leer la cookie deja todas las rutas en renderizado dinámico, sin HTML compartido en caché.
  const theme = await readTheme()
  const mode = getMode()
  const local = mode === 'local'
  const deployment = deploymentOf(process.env)
  const personal = deployment.kind === 'production'
  return (
    <html lang="es-CL" className={GeistSans.variable} data-theme={theme === 'system' ? undefined : theme}>
      <body className="font-sans antialiased">
        <ThemeColor />
        <Shell
          candidate={deployment.kind === 'candidate'}
          privateSpace={mode === 'private'}
          space={
            personal
              ? 'Mi espacio financiero'
              : mode === 'private'
                ? 'Espacio privado de prueba'
                : local
                  ? 'Espacio local'
                  : 'Espacio de demostración'
          }
          banner={
            personal ? undefined : (
              <p className="demo-banner">
                <FlaskConical aria-hidden="true" className="size-4 shrink-0" />
                {mode === 'private'
                  ? 'Prueba privada · Solo datos sintéticos'
                  : local
                    ? 'Modo local con datos sintéticos'
                    : 'Demostración con datos sintéticos'}
              </p>
            )
          }
        >
          {children}
        </Shell>
      </body>
    </html>
  )
}
