import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { deliver } from '../../../ops/deployment/deliver.mjs'
import { parseJsonc } from '../../../ops/deployment/jsonc.mjs'

const sha = 'a'.repeat(40),
  prior = 'b'.repeat(40)
async function scenario(options = {}) {
  const calls = []
  const writes = new Map()
  let stage = 0
  const change = options.changePath ?? (options.migration ? 'db/migrations/new.sql' : '')
  const old = {
    Status: 'SUCCEEDED',
    DeploymentId: 'old',
    Aliases: [{ Type: 'ENVIRONMENT', Url: 'https://fixture.example.test' }],
  }
  const result = await deliver({
    env: {
      SALDO_PRODUCTION_DELIVERY: 'approved',
      SALDO_PRODUCTION_APP: 'fixture-personal',
      SALDO_PREVIEW_APP: 'fixture-preview',
      DELIVERY_SHA: sha,
      SALDO_PRODUCTION_ROLLBACK: options.rollback ? 'approved' : '',
      SALDO_PRODUCTION_SCHEMA_APPROVAL: options.approval ?? '',
    },
    exec: (bin, args) => {
      calls.push([bin, ...args])
      if (bin === 'git') {
        if (args[0] === 'rev-parse') return sha
        if (args[0] !== 'diff') return ''
        if (args.includes('--binary')) return Buffer.from('migración sintética')
        if (args.includes('--name-status')) return `${options.changeStatus ?? 'A'}\t${change}`
        return args.slice(args.indexOf('--') + 1).some((path) => change === path || change.startsWith(`${path}/`))
          ? change
          : ''
      }
      if (args[0] === 'amplifygen3' && args[1] === 'help') return ''
      if (args[1] === 'app') return JSON.stringify({ Backend: options.backend ? {} : null })
      if (args[1] === 'env')
        return JSON.stringify({
          ActiveDeployment: {
            DeploymentId: stage ? (options.replaced ? 'other' : 'new') : 'old',
            Status: 'SUCCEEDED',
          },
        })
      if (args[1] === 'deploy') {
        stage = 1
        return JSON.stringify({ Status: 'SUCCEEDED', DeploymentId: 'new' })
      }
      if (args[2] === 'promote') return '{}'
      return JSON.stringify(stage ? { ...old, DeploymentId: 'new' } : old)
    },
    read: () => options.config ?? '{/* hosting */"deploy": {"build":"fixture",},}',
    mkdir: (path, options) => calls.push(['mkdir', path, options.recursive]),
    write: (path, body) => writes.set(path, JSON.parse(body)),
    pause: async () => {},
    mainSha: async () => (options.stale ? prior : sha),
    send: async (url) =>
      url.pathname === '/entrar'
        ? new Response('ok')
        : Response.json({ commit: options.redundant ? sha : stage && !options.badPostcheck ? sha : prior }),
  })
  return { result, calls, writes }
}
test('JSONC preserva URL y comentarios aparentes dentro de texto', () =>
  assert.deepEqual(parseJsonc('{"url":"https://x.test/*a*/",//comment\n"v":1,}'), { url: 'https://x.test/*a*/', v: 1 }))
test('inyecta al paquete solo la app de producción y verifica el SHA', async () => {
  const { result, calls, writes } = await scenario()
  assert.equal(result.state, 'deployed')
  assert.deepEqual(writes.get('amplify.jsonc'), { name: 'fixture-personal', deploy: { build: 'fixture' } })
  assert.deepEqual(writes.get('public/deployment.json'), { commit: sha })
  assert.ok(calls.some((c) => c[0] === 'mkdir' && c[1] === 'public' && c[2] === true))
  assert.ok(calls.some((c) => c.includes('deploy') && c.includes('fixture-personal')))
})
test('rechaza una configuración con nombre de otro entorno', async () => {
  const { result, calls, writes } = await scenario({ config: '{"name":"fixture-preview","deploy":{}}' })
  assert.equal(result.state, 'failed')
  assert.equal(writes.size, 0)
  assert.equal(
    calls.some((c) => c.includes('deploy')),
    false,
  )
})
test('rechaza un backend AWS inesperado', async () =>
  assert.equal((await scenario({ backend: true })).result.state, 'failed'))
test('bloquea migraciones antes de desplegar', async () => {
  const r = await scenario({ migration: true })
  assert.equal(r.result.state, 'failed')
  assert.equal(
    r.calls.some((c) => c[2] === 'deploy'),
    false,
  )
})
test('solo permite adiciones SQL con autorización del par de commits y su checksum', async () => {
  const digest = createHash('sha256').update('migración sintética').digest('hex')
  const approval = `${prior}:${sha}:${digest}`
  const changePath = 'db/migrations/20261225000000_fixture.sql'
  assert.equal((await scenario({ changePath, approval })).result.state, 'deployed')
  assert.equal((await scenario({ changePath, approval, changeStatus: 'M' })).result.state, 'failed')
  assert.equal((await scenario({ changePath, approval: `${sha}:${prior}:${digest}` })).result.state, 'failed')
})
test('SHA postcheck fallido restaura exactamente deployment anterior autorizado', async () => {
  const r = await scenario({ badPostcheck: true, rollback: true })
  assert.equal(r.result.state, 'failed')
  assert.ok(r.calls.some((c) => c.includes('promote') && c.includes('old')))
})
test('sin autorización no promueve rollback', async () => {
  const r = await scenario({ badPostcheck: true })
  assert.equal(r.result.state, 'failed')
  assert.equal(
    r.calls.some((c) => c.includes('promote')),
    false,
  )
})
test('si otra versión quedó activa no declara éxito ni promueve rollback', async () => {
  const { result, calls } = await scenario({ replaced: true, rollback: true })
  assert.equal(result.state, 'failed')
  assert.equal(
    calls.some((call) => call.includes('promote')),
    false,
  )
})
test('commit ya servido no repite build', async () =>
  assert.equal((await scenario({ redundant: true })).result.state, 'unchanged'))
test('main cambiado entre gate y deploy impide publicación', async () =>
  assert.equal((await scenario({ stale: true })).result.state, 'failed'))

test('JSONC admite coma final seguida de comentario', () =>
  assert.deepEqual(parseJsonc('{"v":1,/* trailing */}'), { v: 1 }))

for (const changePath of [
  'src/infrastructure/db/hosted-operations.ts',
  'src/infrastructure/ingestion/mail/jobs-plan.ts',
  'ops/hosted-jobs/schedule-plan.sql',
  'src/infrastructure/ingestion/mail/store-plan.ts',
  'src/infrastructure/db/backup-operations.ts',
  'src/infrastructure/supabase/migrations.ts',
]) {
  test(`bloquea el plan administrativo modificado: ${changePath}`, async () => {
    const r = await scenario({ changePath })
    assert.equal(r.result.state, 'failed')
    assert.equal(
      r.calls.some((call) => call[2] === 'deploy'),
      false,
    )
  })
}
