const WORKFLOW = 'backup.yml'
const encode = (value) =>
  btoa(typeof value === 'string' ? value : String.fromCharCode(...new Uint8Array(value)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
const equal = async (left, right) => {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
  const [a, b] = await Promise.all([hash(left), hash(right)])
  let difference = 0
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i]
  return difference === 0
}
export async function githubAppJwt(appId, pem, now = Date.now()) {
  if (!/^\d{1,12}$/.test(appId) || !pem.includes('BEGIN PRIVATE KEY') || pem.length > 16384) throw Error()
  const raw = atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''))
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(raw, (c) => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const head = encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const seconds = Math.floor(now / 1000)
  const body = encode(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: appId }))
  const input = `${head}.${body}`
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input))
  return `${input}.${encode(signature)}`
}
export async function smallBody(request) {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const bytes = []
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      if (bytes.length + part.value.length > 2) throw Error()
      bytes.push(...part.value)
    }
    return String.fromCharCode(...bytes)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
/** Guardia durable: sin configuración o sin servicio disponible no se pide ningún token GitHub. */
export async function claimDispatchSlot(env, send = fetch) {
  const origin = env.BACKUP_CLAIM_ORIGIN ?? ''
  const url = URL.canParse(origin) ? new URL(origin) : null
  if (
    !url ||
    url.origin !== origin ||
    url.protocol !== 'https:' ||
    !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) ||
    !/^sb_publishable_[A-Za-z0-9_-]+$/.test(env.BACKUP_CLAIM_PUBLISHABLE_KEY ?? '') ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(env.BACKUP_CLAIM_SECRET ?? '') ||
    env.BACKUP_CLAIM_SECRET === env.BACKUP_TRIGGER_SECRET
  )
    throw Error()
  const result = await send(`${origin}/rest/v1/rpc/claim_backup_dispatch`, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    headers: { apikey: env.BACKUP_CLAIM_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ claim_secret: env.BACKUP_CLAIM_SECRET }),
  })
  if (!result.ok) throw Error()
  const body = await result.text()
  if (body.length > 8 || !['true', 'false'].includes(body.trim())) throw Error()
  return body.trim() === 'true'
}
/** Endpoint sin inputs: no puede elegir repo, rama, workflow, permisos ni carga financiera. */
export async function dispatchBackup(request, env, send = fetch, sign = githubAppJwt, claim = claimDispatchSlot) {
  const response = (status, state) => Response.json({ state }, { status, headers: { 'Cache-Control': 'no-store' } })
  if (new URL(request.url).search) return response(400, 'rejected')
  if (request.method !== 'POST') return response(405, 'rejected')
  if (env.BACKUP_TRIGGER_ENABLED !== 'approved') return response(503, 'disabled')
  if (
    !/^[A-Za-z0-9_-]{43,128}$/.test(env.BACKUP_TRIGGER_SECRET ?? '') ||
    (request.headers.get('authorization')?.length ?? 0) > 140 ||
    !(await equal(request.headers.get('authorization') ?? '', `Bearer ${env.BACKUP_TRIGGER_SECRET}`))
  )
    return response(401, 'rejected')
  try {
    const body = await smallBody(request)
    if (body !== '' && body !== '{}') return response(400, 'rejected')
  } catch {
    return response(400, 'rejected')
  }
  try {
    const repository = env.GITHUB_REPOSITORY
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(repository ?? '')) throw Error()
    if (!/^\d{1,12}$/.test(env.GITHUB_APP_INSTALLATION_ID ?? '') || !/^\d{1,15}$/.test(env.GITHUB_REPOSITORY_ID ?? ''))
      throw Error()
    const api = async (path, token, body) => {
      const r = await send(`https://api.github.com/${path}`, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Saldo-backup-dispatcher',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      if (!r.ok) throw Error()
      return r
    }
    if (!(await claim(env, send))) return response(202, 'already-claimed')
    const jwt = await sign(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY)
    const grant = await (
      await api(`app/installations/${env.GITHUB_APP_INSTALLATION_ID}/access_tokens`, jwt, {
        repository_ids: [Number(env.GITHUB_REPOSITORY_ID)],
        permissions: { actions: 'write' },
      })
    ).json()
    if (
      typeof grant.token !== 'string' ||
      grant.token.length > 16384 ||
      grant.permissions?.actions !== 'write' ||
      Object.entries(grant.permissions ?? {}).some(
        ([k, v]) => k !== 'actions' && !(k === 'metadata' && v === 'read'),
      ) ||
      grant.repositories?.length !== 1 ||
      grant.repositories[0].full_name !== repository
    )
      throw Error()
    const info = await (await api(`repos/${repository}/actions/workflows/${WORKFLOW}`, grant.token)).json()
    if (info.state !== 'active' || info.path !== `.github/workflows/${WORKFLOW}`) throw Error()
    const result = await api(`repos/${repository}/actions/workflows/${WORKFLOW}/dispatches`, grant.token, {
      ref: 'main',
    })
    if (result.status !== 204) throw Error()
    return response(202, 'dispatched')
  } catch {
    return response(502, 'failed')
  }
}
