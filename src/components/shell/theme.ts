export const THEME_COOKIE = 'saldo-theme'
export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]
export const parseTheme = (value: string | undefined): Theme => THEMES.find((theme) => theme === value) ?? 'system'
