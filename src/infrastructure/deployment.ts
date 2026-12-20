import { runtimeOf } from './runtime'

export type Deployment = {
  kind: 'synthetic' | 'candidate' | 'production'
  accountLifecycle: boolean
  publicRegistration: boolean
}

/** El perfil de datos es independiente de NODE_ENV: un build optimizado también puede ser sintético. */
export function deploymentOf(env: Readonly<Record<string, string | undefined>>): Deployment {
  const kind = env.SALDO_DEPLOYMENT_KIND ?? 'synthetic'
  if (!['synthetic', 'candidate', 'production'].includes(kind)) throw new Error('Perfil de despliegue inválido')
  const publicFlag = env.SALDO_PUBLIC_REGISTRATION
  if (publicFlag !== undefined && publicFlag !== 'enabled')
    throw new Error('Configuración de registro público inválida')
  const publicRegistration = publicFlag === 'enabled'
  const lifecycle = env.SALDO_ACCOUNT_LIFECYCLE
  if (lifecycle !== undefined && lifecycle !== 'invite') throw new Error('Registro público no habilitado')
  if (
    publicRegistration &&
    (lifecycle !== 'invite' ||
      env.SALDO_PUBLIC_REGISTRATION_AUTHORIZATION !== 'approved' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(env.SALDO_AUTH_CAPTCHA_SITE_KEY ?? ''))
  )
    throw new Error('La apertura pública requiere autorización y protección contra abuso')
  if (kind !== 'synthetic') {
    const runtime = runtimeOf(env)
    const previewBackend = env.SALDO_PREVIEW_SUPABASE_URL
    const previewOrigin = env.SALDO_PREVIEW_APP_ORIGIN
    if (
      runtime.mode !== 'private' ||
      !previewBackend ||
      !previewOrigin ||
      !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(previewBackend) ||
      !URL.canParse(previewOrigin) ||
      new URL(previewOrigin).protocol !== 'https:' ||
      new URL(previewOrigin).origin !== previewOrigin ||
      runtime.supabaseUrl === previewBackend ||
      runtime.appOrigin === previewOrigin
    )
      throw new Error('Producción requiere backend y origen separados del preview')
    if (kind === 'production' && env.SALDO_PRODUCTION_AUTHORIZATION !== 'approved')
      throw new Error('La activación de datos personales requiere autorización')
  }
  return { kind: kind as Deployment['kind'], accountLifecycle: lifecycle === 'invite', publicRegistration }
}

/** Una versión candidata admite preparar el acceso, pero no operaciones financieras desde acciones directas. */
export function requireFinancialDeployment(env: Readonly<Record<string, string | undefined>>) {
  if (deploymentOf(env).kind === 'candidate') throw new Error('El entorno personal todavía está en preparación')
}

/** Preparación del acceso y espacio vacío; no abre comandos financieros ni fuentes personales. */
export function personalSetupAllowed(env: Readonly<Record<string, string | undefined>>): boolean {
  const flag = env.SALDO_PERSONAL_SETUP
  if (flag !== undefined && flag !== 'approved') throw new Error('Configuración de preparación personal inválida')
  const deployment = deploymentOf(env)
  if (flag !== undefined && deployment.kind !== 'candidate')
    throw new Error('La preparación personal solo corresponde al candidato')
  return deployment.kind === 'candidate' && flag === 'approved'
}
export function requireSpaceDeployment(env: Readonly<Record<string, string | undefined>>) {
  if (personalSetupAllowed(env)) return
  requireFinancialDeployment(env)
}
