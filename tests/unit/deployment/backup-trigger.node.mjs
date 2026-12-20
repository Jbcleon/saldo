import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dispatchBackup, githubAppJwt } from '../../../ops/backup-trigger/dispatcher.mjs'

const env = {
  BACKUP_TRIGGER_ENABLED: 'approved',
  BACKUP_TRIGGER_SECRET: 's'.repeat(43),
  GITHUB_APP_INSTALLATION_ID: '123',
  GITHUB_REPOSITORY_ID: '456',
  GITHUB_REPOSITORY: 'saldo-fixture/app',
  GITHUB_APP_ID: '789',
  GITHUB_APP_PRIVATE_KEY: 'synthetic',
}
const request = (body = '', secret = env.BACKUP_TRIGGER_SECRET) =>
  new Request('https://fixture.example.test', { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, body })
const flow = () => {
  const calls = []
  const send = async (url, init) => {
    calls.push([url, init])
    return url.endsWith('access_tokens')
      ? Response.json({
          token: 'synthetic',
          permissions: { actions: 'write', metadata: 'read' },
          repositories: [{ full_name: 'saldo-fixture/app' }],
        })
      : url.endsWith('dispatches')
        ? new Response(null, { status: 204 })
        : Response.json({ state: 'active', path: '.github/workflows/backup.yml' })
  }
  return { calls, send }
}
test('cerrado por defecto', async () =>
  assert.equal((await dispatchBackup(request(), { ...env, BACKUP_TRIGGER_ENABLED: '' })).status, 503))
test('rechaza credencial incorrecta antes de GitHub', async () => {
  const f = flow()
  assert.equal((await dispatchBackup(request('', 'bad'), env, f.send)).status, 401)
  assert.equal(f.calls.length, 0)
})
test('rechaza inputs elegidos por caller', async () => {
  const f = flow()
  assert.equal((await dispatchBackup(request('{"ref":"other"}'), env, f.send)).status, 400)
  assert.equal(f.calls.length, 0)
})
test('token acotado a un repo, únicamente workflow fijo en main', async () => {
  const f = flow()
  assert.equal(
    (
      await dispatchBackup(
        request(),
        env,
        f.send,
        async () => 'synthetic-jwt',
        async () => true,
      )
    ).status,
    202,
  )
  assert.deepEqual(JSON.parse(f.calls[0][1].body), { repository_ids: [456], permissions: { actions: 'write' } })
  assert.deepEqual(JSON.parse(f.calls[2][1].body), { ref: 'main' })
  assert.equal(f.calls[2][1].redirect, 'error')
})
test('no reactiva workflow deshabilitado', async () => {
  let calls = 0
  const r = await dispatchBackup(
    request(),
    env,
    async () => {
      calls++
      return calls === 1
        ? Response.json({
            token: 'synthetic',
            permissions: { actions: 'write' },
            repositories: [{ full_name: 'saldo-fixture/app' }],
          })
        : Response.json({ state: 'disabled_manually', path: '.github/workflows/backup.yml' })
    },
    async () => 'synthetic',
    async () => true,
  )
  assert.equal(r.status, 502)
  assert.equal(calls, 2)
})
test('JWT de App usa biblioteca estándar, máximo 10min', async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  const bytes = await crypto.subtle.exportKey('pkcs8', pair.privateKey)
  const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(bytes).toString('base64')}\n-----END PRIVATE KEY-----`
  const jwt = await githubAppJwt('789', pem, 1000000)
  const [h, b, s] = jwt.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url')), { iat: 940, exp: 1540, iss: '789' })
  assert.equal(
    await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      pair.publicKey,
      Buffer.from(s, 'base64url'),
      new TextEncoder().encode(`${h}.${b}`),
    ),
    true,
  )
})

test('rechaza token de instalación con permisos adicionales', async () => {
  const r = await dispatchBackup(
    request(),
    env,
    async () =>
      Response.json({
        token: 'synthetic',
        permissions: { actions: 'write', contents: 'write' },
        repositories: [{ full_name: 'saldo-fixture/app' }],
      }),
    async () => 'synthetic',
    async () => true,
  )
  assert.equal(r.status, 502)
})
test('rechaza token de instalación de otro repositorio', async () => {
  const r = await dispatchBackup(
    request(),
    env,
    async () =>
      Response.json({
        token: 'synthetic',
        permissions: { actions: 'write' },
        repositories: [{ full_name: 'other/saldo' }],
      }),
    async () => 'synthetic',
    async () => true,
  )
  assert.equal(r.status, 502)
})

test('rechaza query sin tocar GitHub', async () => {
  const f = flow()
  const r = new Request('https://fixture.example.test?ref=dev', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.BACKUP_TRIGGER_SECRET}` },
  })
  assert.equal((await dispatchBackup(r, env, f.send)).status, 400)
  assert.equal(f.calls.length, 0)
})
test('limita cuerpo real y cancela stream sobredimensionado', async () => {
  let cancelled = false
  const f = flow()
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array([123, 125]))
      c.enqueue(new Uint8Array([0]))
    },
    cancel() {
      cancelled = true
    },
  })
  const r = new Request('https://fixture.example.test', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.BACKUP_TRIGGER_SECRET}` },
    body: stream,
    duplex: 'half',
  })
  assert.equal((await dispatchBackup(r, env, f.send)).status, 400)
  assert.equal(cancelled, true)
  assert.equal(f.calls.length, 0)
})
test('guardia no disponible falla cerrado antes de token GitHub', async () => {
  const f = flow()
  assert.equal(
    (
      await dispatchBackup(
        request(),
        env,
        f.send,
        async () => 'synthetic',
        async () => {
          throw Error()
        },
      )
    ).status,
    502,
  )
  assert.equal(f.calls.length, 0)
})
test('claim repetido no hace llamadas GitHub', async () => {
  const f = flow()
  const r = await dispatchBackup(
    request(),
    env,
    f.send,
    async () => 'synthetic',
    async () => false,
  )
  assert.equal((await r.json()).state, 'already-claimed')
  assert.equal(f.calls.length, 0)
})
