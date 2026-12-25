import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseJsonc } from './jsonc.mjs'

export async function deliver({
  env = process.env,
  exec = execFileSync,
  read = readFileSync,
  mkdir = mkdirSync,
  write = writeFileSync,
  send = fetch,
  pause = (ms) => new Promise((r) => setTimeout(r, ms)),
  mainSha,
} = {}) {
  if (!mainSha)
    mainSha = async () => {
      const response = await send(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/branches/main`, {
        headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw Error()
      return (await response.json()).commit.sha
    }
  const aws = (args) =>
    JSON.parse(
      exec('aws', ['amplifygen3', ...args, '--app', env.SALDO_PRODUCTION_APP, '--output', 'json'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 4 * 1024 * 1024,
      }),
    )
  const version = async (origin) => {
    const u = new URL('/deployment.json', origin)
    u.searchParams.set('verify', crypto.randomUUID())
    const r = await send(u, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw Error()
    const body = await r.text()
    if (body.length > 256) throw Error()
    return JSON.parse(body).commit
  }
  const activeDeployment = () => aws(['env', 'get', '--env', 'production']).ActiveDeployment
  let old, current
  try {
    if (
      env.SALDO_PRODUCTION_DELIVERY !== 'approved' ||
      !/^[a-z][a-z0-9-]{2,50}$/.test(env.SALDO_PRODUCTION_APP ?? '') ||
      !env.SALDO_PREVIEW_APP ||
      env.SALDO_PREVIEW_APP === env.SALDO_PRODUCTION_APP ||
      !/^[a-f0-9]{40}$/.test(env.DELIVERY_SHA ?? '')
    )
      throw Error()
    if (exec('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== env.DELIVERY_SHA) throw Error()
    if (exec('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) throw Error()
    // La versión de CLI se provisiona y verifica antes de activar; no descarga ejecutables sin checksum.
    exec('aws', ['amplifygen3', 'help'], { stdio: 'ignore' })
    const app = aws(['app', 'get'])
    if (app.Backend !== null) throw Error() // Supabase permanece como backend independiente.
    const config = parseJsonc(read('amplify.jsonc', 'utf8'))
    if (config.backend || (config.name !== undefined && config.name !== env.SALDO_PRODUCTION_APP)) throw Error()
    const active = activeDeployment()
    if (active?.Status !== 'SUCCEEDED' || !active.DeploymentId) throw Error()
    old = aws(['deployment', 'get', '--env', 'production', '--id', active.DeploymentId])
    if (old.Status !== 'SUCCEEDED' || old.DeploymentId !== active.DeploymentId) throw Error()
    const alias = old.Aliases?.find((a) => a.Type === 'ENVIRONMENT')?.Url
    if (!alias || new URL(alias).protocol !== 'https:') throw Error()
    const previousSha = await version(alias)
    if (!/^[a-f0-9]{40}$/.test(previousSha ?? '')) throw Error()
    if (previousSha === env.DELIVERY_SHA) {
      process.stdout.write('Este commit ya está desplegado.')
      return { state: 'unchanged' }
    }
    // Todo cambio de esquema necesita el procedimiento administrativo, fuera del deploy web.
    const changed = exec(
      'git',
      [
        'diff',
        '--name-only',
        previousSha,
        env.DELIVERY_SHA,
        '--',
        'db/migrations',
        'src/infrastructure/db/hosted-operations.ts',
        'src/infrastructure/ingestion/mail/jobs-plan.ts',
        'ops/hosted-jobs/schedule-plan.sql',
        'src/infrastructure/supabase/migrations.ts',
        'src/infrastructure/db/backup-access.ts',
        'src/infrastructure/db/backup-operations.ts',
        'src/infrastructure/db/owned-snapshot.ts',
        'src/infrastructure/db/candidate-access.ts',
        'src/infrastructure/ingestion/mail/store-plan.ts',
      ],
      {
        encoding: 'utf8',
      },
    ).trim()
    if (changed) {
      const paths = changed.split('\n')
      if (paths.some((path) => !/^db\/migrations\/\d{14}_[a-z0-9_]+\.sql$/.test(path))) throw Error()
      const statuses = exec(
        'git',
        ['diff', '--name-status', '--no-renames', previousSha, env.DELIVERY_SHA, '--', ...paths],
        {
          encoding: 'utf8',
        },
      ).trim()
      if (statuses !== paths.map((path) => `A\t${path}`).join('\n')) throw Error()
      const patch = exec('git', [
        'diff',
        '--binary',
        '--no-ext-diff',
        '--no-color',
        previousSha,
        env.DELIVERY_SHA,
        '--',
        'db/migrations',
      ])
      const digest = createHash('sha256').update(patch).digest('hex')
      if (env.SALDO_PRODUCTION_SCHEMA_APPROVAL !== `${previousSha}:${env.DELIVERY_SHA}:${digest}`) throw Error()
    }
    if ((await mainSha()) !== env.DELIVERY_SHA) throw Error()
    // Amplify requiere name en el archivo subido, incluso cuando recibe --app.
    write('amplify.jsonc', `${JSON.stringify({ ...config, name: env.SALDO_PRODUCTION_APP }, null, 2)}\n`)
    mkdir('public', { recursive: true })
    write('public/deployment.json', `${JSON.stringify({ commit: env.DELIVERY_SHA })}\n`)
    current = aws(['deploy', '--env', 'production'])
    if (current.Status !== 'SUCCEEDED' || !current.DeploymentId) throw Error()
    let good = false
    for (let attempt = 0; attempt < 6 && !good; attempt++) {
      try {
        good = (await version(alias)) === env.DELIVERY_SHA && activeDeployment()?.DeploymentId === current.DeploymentId
      } catch {}
      if (!good && attempt < 5) await pause(10000)
    }
    if (!good) throw Error()
    const login = await send(new URL('/entrar', alias), {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    if (login.status !== 200) throw Error()
    return { state: 'deployed', commit: env.DELIVERY_SHA }
  } catch {
    // El rollback conserva exactamente el deployment conocido; nunca revierte SQL ni imprime respuestas con política IAM.
    if (current?.DeploymentId && old?.DeploymentId && env.SALDO_PRODUCTION_ROLLBACK === 'approved') {
      try {
        if (activeDeployment()?.DeploymentId === current.DeploymentId)
          aws(['deployment', 'promote', '--id', old.DeploymentId, '--env', 'production'])
      } catch {
        process.stderr.write('La recuperación del hosting requiere intervención operativa.')
      }
    }
    process.stderr.write(
      'No se acreditó una publicación válida. Revisar evidencia privada; no repetir el deploy automáticamente.',
    )
    return { state: 'failed' }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await deliver()
  if (result.state === 'failed') process.exitCode = 1
}
