'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { parseTheme, type Theme, themeColors } from './theme'

/** Conserva las dos entradas SSR: el sistema elige la aplicable sin listeners. */
export function syncThemeColor(theme: Theme) {
  for (const { media, color } of themeColors(theme)) {
    document
      .querySelector<HTMLMetaElement>(`meta[name="theme-color"][media="${media}"]`)
      ?.setAttribute('content', color)
  }
}

export function ThemeColor() {
  const pathname = usePathname()
  useEffect(() => {
    if (!pathname) return
    // También al regresar a una ruta prefetched antes de cambiar la preferencia.
    syncThemeColor(parseTheme(document.documentElement.dataset.theme ?? 'system'))
  }, [pathname])
  return null
}
