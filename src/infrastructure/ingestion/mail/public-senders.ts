/** Direcciones técnicas de notificaciones indicadas por el propietario, no prueba de autenticidad. */
export const PUBLIC_BANK_NOTIFICATION_SENDERS = [
  'enviodigital@bancoedwards.cl',
  'serviciodetransferencias@bancochile.cl',
] as const

/** Solo esta fuente técnica puede publicar esos remitentes; no es una excepción para correos capturados o logs. */
export function isPublicSenderCatalog(file: string, value: string): boolean {
  return (
    file === 'src/infrastructure/ingestion/mail/public-senders.ts' &&
    (PUBLIC_BANK_NOTIFICATION_SENDERS as readonly string[]).includes(value.toLowerCase())
  )
}
