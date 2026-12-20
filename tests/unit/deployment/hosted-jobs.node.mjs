import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleJob } from '../../../ops/hosted-jobs/bff.mjs'
import { relayJob } from '../../../ops/hosted-jobs/relay.mjs'
import { emptyJobBody } from '../../../ops/hosted-jobs/request.mjs'

const cron = 'c'.repeat(43),
  backup = 'b'.repeat(43),
  mail = 'm'.repeat(43)
const env = {
  SALDO_HOSTED_JOBS_ENABLED: 'approved',
  SALDO_CRON_TRIGGER_SECRET: cron,
  SALDO_BACKUP_JOB_SECRET: backup,
  SALDO_MAIL_JOB_SECRET: mail,
  SALDO_JOB_ORIGIN: 'https://fixture.amplify.app',
}
const req = (secret = cron, body = '', suffix = '') =>
  new Request(`https://fixture.example.test/${suffix}`, {
    method: 'POST',
    body,
    headers: { Authorization: `Bearer ${secret}` },
  })
test('relay apagado por defecto', async () => assert.equal((await relayJob(req(), {}, 'backup')).status, 503))
test('caller no puede elegir tarea/url por query', async () => {
  let n = 0
  assert.equal(
    (
      await relayJob(req(cron, '', '?url=https://other.test'), env, 'backup', async () => {
        n++
      })
    ).status,
    401,
  )
  assert.equal(n, 0)
})
test('relay fija endpoint y usa secreto diferente sin retransmitir el del cron', async () => {
  let seen
  const r = await relayJob(req(), env, 'backup', async (url, init) => {
    seen = { url: url.href, ...init }
    return Response.json({ state: 'completed' })
  })
  assert.equal(r.status, 200)
  assert.equal(seen.url, 'https://fixture.amplify.app/api/operations/backup')
  assert.equal(seen.headers.Authorization, `Bearer ${backup}`)
  assert.equal(seen.body, '')
  assert.equal(seen.redirect, 'error')
})
test('relay rechaza claves compartidas', async () =>
  assert.equal((await relayJob(req(), { ...env, SALDO_BACKUP_JOB_SECRET: cron }, 'backup')).status, 502))
test('relay no admite HTTP de origen', async () =>
  assert.equal(
    (await relayJob(req(), { ...env, SALDO_JOB_ORIGIN: 'http://fixture.amplify.app' }, 'backup')).status,
    502,
  ))
test('BFF sin autorización no usa worker', async () => {
  let n = 0
  const r = await handleJob(req(), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      close: async () => {},
      claim: async () => {
        n++
      },
    }),
  })
  assert.equal(r.status, 401)
  assert.equal(n, 0)
})
test('BFF requiere guardia y ejecuta chunk con señal y deadline', async () => {
  let n = 0
  const r = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      close: async () => {},
      claim: async () => 'synthetic-claim',
      fail: async () => {},
      runChunk: async ({ signal, deadline }) => {
        assert.ok(signal instanceof AbortSignal)
        assert.ok(deadline <= Date.now() + 40000)
        n++
        return { state: 'completed' }
      },
    }),
  })
  assert.equal(r.status, 200)
  assert.equal(n, 1)
})
test('BFF claim perdido no ejecuta chunk', async () => {
  const r = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      close: async () => {},
      claim: async () => null,
      runChunk: async () => {
        throw Error()
      },
      fail: async () => {},
    }),
  })
  assert.equal((await r.json()).state, 'deferred')
})
test('BFF fallo devuelve genérico y conserva reporte por claim', async () => {
  let failed = false
  const r = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      close: async () => {},
      claim: async () => 'synthetic',
      runChunk: async () => {
        throw Error('private synthetic details')
      },
      fail: async () => {
        failed = true
      },
    }),
  })
  assert.equal(r.status, 503)
  assert.equal(failed, true)
  assert.equal((await r.json()).state, 'failed')
})
test('BFF rechaza bytes reales por encima de 2 y cancela stream', async () => {
  let cancelled = false
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array([123, 125, 0]))
    },
    cancel() {
      cancelled = true
    },
  })
  const request = new Request('https://fixture.example.test', {
    method: 'POST',
    headers: { Authorization: `Bearer ${backup}` },
    body: stream,
    duplex: 'half',
  })
  assert.equal((await handleJob(request, { enabled: 'approved', secret: backup })).status, 400)
  assert.equal(cancelled, true)
})

test('deadline global ya vencido impide otro efecto HTTP', async () => {
  const { deadlineFetch } = await import('../../../ops/hosted-jobs/deadline.mjs')
  let n = 0
  const send = deadlineFetch({
    deadline: Date.now() - 1,
    send: async () => {
      n++
      return new Response()
    },
  })
  await assert.rejects(send('https://fixture.example.test'))
  assert.equal(n, 0)
})
test('señal abortada impide ejecutar petición aunque quede tiempo', async () => {
  const { deadlineFetch } = await import('../../../ops/hosted-jobs/deadline.mjs')
  const c = new AbortController()
  c.abort()
  let n = 0
  const send = deadlineFetch({
    deadline: Date.now() + 10000,
    signal: c.signal,
    send: async () => {
      n++
      return new Response()
    },
  })
  await assert.rejects(send('https://fixture.example.test'))
  assert.equal(n, 0)
})
test('per-request abort se combina con global, nunca se sustituye', async () => {
  const { deadlineFetch } = await import('../../../ops/hosted-jobs/deadline.mjs')
  const per = new AbortController()
  per.abort()
  let calls = 0
  const send = deadlineFetch({
    deadline: Date.now() + 10000,
    send: async () => {
      calls++
      return new Response()
    },
  })
  await assert.rejects(send('https://fixture.example.test', { signal: per.signal }))
  assert.equal(calls, 0)
})

for (const [name, request, enabled, status] of [
  ['bearer inválido', req(cron), 'approved', 401],
  ['gate apagado', req(backup), '', 503],
  ['query', req(backup, '', '?owner=someone'), 'approved', 401],
  ['body inválido', req(backup, 'bad'), 'approved', 400],
])
  test(`factory no se abre con ${name}`, async () => {
    let calls = 0
    const result = await handleJob(request, {
      enabled,
      secret: backup,
      jobFactory: async () => {
        calls++
        throw Error()
      },
    })
    assert.equal(result.status, status)
    assert.equal(calls, 0)
  })
test('factory y claim reciben el mismo contexto global de IO', async () => {
  let opened
  const result = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async (context) => {
      opened = context
      assert.equal(typeof context.send, 'function')
      assert.ok(context.signal instanceof AbortSignal)
      return {
        close: async () => {},
        claim: async (context) => {
          assert.equal(context, opened)
          return 'synthetic'
        },
        runChunk: async (context) => {
          assert.equal(context.deadline, opened.deadline)
          assert.equal(context.signal, opened.signal)
          return { state: 'completed' }
        },
        fail: async () => {},
      }
    },
  })
  assert.equal(result.status, 200)
})
test('cleanup recibe deadline y fetch cooperativos separados y acotados', async () => {
  let cleaned = false
  const result = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      close: async () => {},
      claim: async () => 'synthetic',
      runChunk: async () => {
        throw Error()
      },
      fail: async (_, context) => {
        assert.ok(context.deadline <= Date.now() + 2000)
        assert.ok(context.signal instanceof AbortSignal)
        assert.equal(typeof context.send, 'function')
        cleaned = true
      },
    }),
  })
  assert.equal(result.status, 503)
  assert.equal(cleaned, true)
})

test('apertura que consume el presupuesto impide adquirir claim', async () => {
  let claims = 0
  const response = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    budget: 1,
    jobFactory: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return {
        close: async () => {},
        claim: async () => {
          claims++
          return 'synthetic'
        },
        runChunk: async () => ({ state: 'completed' }),
        fail: async () => {},
      }
    },
  })
  assert.equal(response.status, 503)
  assert.equal(claims, 0)
})

test('close se ejecuta con claim deferred sin activar trabajo ni fail', async () => {
  const events = []
  const response = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      claim: async () => null,
      runChunk: async () => {
        events.push('work')
        return { state: 'completed' }
      },
      fail: async () => {
        events.push('fail')
      },
      close: async (context) => {
        events.push('close')
        assert.ok(context.deadline <= Date.now() + 1000)
        assert.ok(context.signal instanceof AbortSignal)
      },
    }),
  })
  assert.equal((await response.json()).state, 'deferred')
  assert.deepEqual(events, ['close'])
})
test('close se ejecuta cuando claim falla y no libera lease', async () => {
  const events = []
  const response = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      claim: async () => {
        throw Error()
      },
      runChunk: async () => {
        events.push('work')
      },
      fail: async () => {
        events.push('fail')
      },
      close: async () => {
        events.push('close')
      },
    }),
  })
  assert.equal(response.status, 503)
  assert.deepEqual(events, ['close'])
})
test('close se ejecuta si el deadline expiró tras devolver la factory', async () => {
  let closed = 0,
    claims = 0
  const response = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    budget: 1,
    jobFactory: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return {
        claim: async () => {
          claims++
          return null
        },
        runChunk: async () => {},
        fail: async () => {},
        close: async () => {
          closed++
        },
      }
    },
  })
  assert.equal(response.status, 503)
  assert.equal(closed, 1)
  assert.equal(claims, 0)
})
test('fallo de chunk y de fail no omite cierre finally', async () => {
  const events = []
  const response = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      claim: async () => 'synthetic',
      runChunk: async () => {
        throw Error()
      },
      fail: async () => {
        events.push('fail')
        throw Error()
      },
      close: async () => {
        events.push('close')
      },
    }),
  })
  assert.equal(response.status, 503)
  assert.deepEqual(events, ['fail', 'close'])
})
test('cierre fallido no devuelve éxito ficticio ni llama fail sobre trabajo completado', async () => {
  let failures = 0
  const response = await handleJob(req(backup), {
    enabled: 'approved',
    secret: backup,
    jobFactory: async () => ({
      claim: async () => 'synthetic',
      runChunk: async () => ({ state: 'completed' }),
      fail: async () => {
        failures++
      },
      close: async () => {
        throw Error()
      },
    }),
  })
  assert.equal(response.status, 503)
  assert.equal(failures, 0)
  assert.equal((await response.json()).state, 'failed')
})

test('un cuerpo incompleto al vencer el plazo se cancela y rechaza', async () => {
  let cancelled = false
  const body = new ReadableStream({
    cancel() {
      cancelled = true
    },
  })
  assert.equal(await emptyJobBody({ body }, 5), false)
  assert.equal(cancelled, true)
})
