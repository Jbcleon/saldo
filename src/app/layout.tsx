import { GeistSans } from 'geist/font/sans'
import { FlaskConical } from 'lucide-react'
import type { Metadata, Viewport } from 'next'
import { cookies } from 'next/headers'
import type { ReactNode } from 'react'
import { Shell } from '@/components/shell/shell'
import { parseTheme, THEME_COOKIE } from '@/components/shell/theme'
import './globals.css'

export const metadata: Metadata = {
  title: { default: 'Saldo', template: '%s | Saldo' },
  description: 'Tu dinero, en perspectiva.',
  appleWebApp: { capable: true, title: 'Saldo' },
  formatDetection: { telephone: false },
  robots: { index: false, follow: false },
}

const PAPER = { light: '#f6f7f3', dark: '#101612' }

const readTheme = async () => parseTheme((await cookies()).get(THEME_COOKIE)?.value)

/** La barra del sistema acompaña al tema elegido, o al del dispositivo en "Automático". */
export async function generateViewport(): Promise<Viewport> {
  const theme = await readTheme()
  return {
    viewportFit: 'cover',
    themeColor:
      theme === 'system'
        ? [
            { media: '(prefers-color-scheme: light)', color: PAPER.light },
            { media: '(prefers-color-scheme: dark)', color: PAPER.dark },
          ]
        : PAPER[theme],
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Leer la cookie deja todas las rutas en renderizado dinámico, sin HTML compartido en caché.
  const theme = await readTheme()
  return (
    <html lang="es-CL" className={GeistSans.variable} data-theme={theme === 'system' ? undefined : theme}>
      <body className="font-sans antialiased">
        <Shell
          banner={
            <p className="mb-6 flex items-center gap-2 text-ink-soft text-sm">
              <FlaskConical aria-hidden="true" className="size-4 shrink-0" />
              Demostración con datos inventados. Nada de lo que ves es real.
            </p>
          }
        >
          {children}
        </Shell>
      </body>
    </html>
  )
}
