'use client'

import { useEffect, useState } from 'react'
import { parseTheme, THEME_COOKIE, type Theme } from './theme'
import { syncThemeColor } from './theme-color'

const OPTIONS: { value: Theme; label: string }[] = [
  { value: 'light', label: 'Claro' },
  { value: 'system', label: 'Automático' },
  { value: 'dark', label: 'Oscuro' },
]

export function ThemeSwitch({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState(initial)
  useEffect(() => {
    setTheme(parseTheme(document.documentElement.dataset.theme ?? 'system'))
  }, [])

  function choose(next: Theme) {
    setTheme(next)
    if (next === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = next
    // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API no está en todas las versiones de Safari.
    document.cookie = `${THEME_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`
    syncThemeColor(next)
  }

  return (
    <fieldset>
      <legend className="sr-only">Tema</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-lg bg-paper p-1">
        {OPTIONS.map((option) => (
          <label
            key={option.value}
            className="flex min-h-11 cursor-pointer items-center rounded-md px-4 text-sm has-checked:bg-surface has-checked:font-medium has-checked:text-brand has-focus-visible:outline-2 has-focus-visible:outline-brand has-focus-visible:outline-offset-2"
          >
            <input
              type="radio"
              name="theme"
              value={option.value}
              checked={theme === option.value}
              onChange={() => choose(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
