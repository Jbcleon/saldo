export const THEME_COOKIE = 'saldo-theme'
export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]
export const parseTheme = (value: string | undefined): Theme => THEMES.find((theme) => theme === value) ?? 'light'

// Colores de la superficie aprobada, compartidos por viewport SSR y selección cliente.
const SURFACE = { light: '#ffffff', dark: '#151a17' }

export const themeColors = (theme: Theme) =>
  (['light', 'dark'] as const).map((scheme) => ({
    media: `(prefers-color-scheme: ${scheme})`,
    color: SURFACE[theme === 'system' ? scheme : theme],
  }))
