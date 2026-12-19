/** Rutas de acceso exactas: no vuelven públicos los prefijos ni sus descendientes. */
export const ACCESS_ROUTES = [
  '/entrar',
  '/crear-cuenta',
  '/confirmar-correo',
  '/recuperar',
  '/seguridad/clave',
  '/verificar',
  '/seguridad',
  '/comenzar',
] as const
export const PUBLIC_ACCESS_ROUTES = ['/entrar', '/crear-cuenta', '/confirmar-correo', '/recuperar'] as const
