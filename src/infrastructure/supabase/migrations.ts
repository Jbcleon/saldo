/**
 * Adaptación de plataforma, sin cambiar las migraciones originales ya aplicadas en local.
 * Supabase entrega auth.uid() como UUID; el vínculo estable de Saldo conserva subject en texto.
 * La salida se registra con su propia huella en el destino.
 */
export const SUPABASE_DEFAULT_PRIVILEGES = [
  'alter default privileges in schema public revoke execute on functions from public, anon, authenticated, service_role;',
  '',
].join('\n')

export const SUPABASE_PERMISSIONS = [
  SUPABASE_DEFAULT_PRIVILEGES,
  'revoke all on all functions in schema public, private from public, anon, service_role;',
].join('\n')

const IDENTITY = '20261212231000_identity.sql'
const COMPARISONS = [
  'where link.subject = (select auth.uid()) and link.revoked_at is null',
  'using (subject = (select auth.uid()));',
] as const

export function supabaseMigration(name: string, sql: string): string {
  if (name !== IDENTITY) return sql
  let adapted = sql
  for (const comparison of COMPARISONS) {
    if (adapted.split(comparison).length !== 2)
      throw new Error('La migración de identidad cambió: revisa su adaptación')
    adapted = adapted.replace(comparison, comparison.replace('auth.uid())', 'auth.uid()::text)'))
  }
  return SUPABASE_DEFAULT_PRIVILEGES + adapted
}
