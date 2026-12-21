import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export function deliveryReadiness(event, repository, mainSha, runs) {
  const run = event.workflow_run
  if (
    !/^[a-f0-9]{40}$/.test(mainSha) ||
    !run ||
    run.head_sha !== mainSha ||
    run.event !== 'push' ||
    run.head_branch !== 'main' ||
    run.head_repository?.full_name !== repository ||
    event.repository?.full_name !== repository ||
    run.name !== 'CI' ||
    run.conclusion !== 'success'
  )
    return 'rejected'
  const controls = ['.github/workflows/ci.yml', '.github/workflows/security.yml'].map((path) => {
    const candidates = runs
      .filter(
        (r) =>
          r.path === path &&
          r.event === 'push' &&
          r.head_branch === 'main' &&
          r.head_sha === mainSha &&
          r.head_repository?.full_name === repository,
      )
      .sort((a, b) => b.id - a.id)
    return candidates[0]
  })
  if (controls.some((control) => control?.status === 'completed' && control.conclusion !== 'success')) return 'rejected'
  return controls.every((control) => control?.status === 'completed') ? 'ready' : 'waiting'
}
export function protectionReady(rules, sets, auditedRevisions) {
  const types = new Set(rules.map((r) => r.type))
  const contexts = new Set(
    rules
      .filter((r) => r.type === 'required_status_checks')
      .flatMap((r) => r.parameters?.required_status_checks ?? [])
      .map((c) => c.context),
  )
  const ids = new Set(rules.map((r) => r.ruleset_id))
  return (
    ['pull_request', 'required_status_checks', 'deletion', 'non_fast_forward'].every((t) => types.has(t)) &&
    ['quality', 'integration', 'e2e', 'codeql', 'dependency-review'].every((c) => contexts.has(c)) &&
    rules
      .filter((r) => r.type === 'required_status_checks')
      .every((r) => r.parameters?.strict_required_status_checks_policy === true) &&
    ids.size > 0 &&
    [...ids].every((id) =>
      sets.some(
        (s) =>
          s.id === id &&
          s.enforcement === 'active' &&
          typeof s.updated_at === 'string' &&
          Date.parse(auditedRevisions?.[id]) === Date.parse(s.updated_at) &&
          (s.bypass_actors === undefined || (Array.isArray(s.bypass_actors) && s.bypass_actors.length === 0)),
      ),
    )
  )
}
export function mergedThroughMain(pulls, repository, sha) {
  return pulls.some(
    (pull) =>
      pull.merged_at &&
      pull.state === 'closed' &&
      pull.merge_commit_sha === sha &&
      pull.base?.ref === 'main' &&
      pull.base.repo?.full_name === repository,
  )
}
async function approveDelivery() {
  const authorization = process.env.SALDO_PRODUCTION_DELIVERY
  if (!authorization) {
    process.stdout.write('La publicación en producción todavía no está autorizada.\n')
    return
  }
  if (authorization !== 'approved') throw Error()
  const repository = process.env.GITHUB_REPOSITORY
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw Error()
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const get = async (path) => {
    const r = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    })
    if (!r.ok) throw new Error(`GitHub rechazó la consulta ${path.split('/')[0]} (HTTP ${r.status})`)
    return r.json()
  }
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error()
  if (event.workflow_run?.head_sha !== sha) return
  const [rules, pulls] = await Promise.all([get('rules/branches/main'), get(`commits/${sha}/pulls`)])
  const sets = await Promise.all([...new Set(rules.map((r) => r.ruleset_id))].map((id) => get(`rulesets/${id}`)))
  const auditedRevisions = JSON.parse(process.env.SALDO_PRODUCTION_RULESETS ?? '{}')
  if (!protectionReady(rules, sets, auditedRevisions))
    throw new Error('La revisión de reglas activas de main no coincide')
  if (!mergedThroughMain(pulls, repository, sha)) throw new Error('GitHub no acredita una PR integrada con este SHA')
  // CI dispara una sola vez por ejecución. Security puede terminar después.
  for (let attempt = 0; attempt < 19; attempt++) {
    const [main, data] = await Promise.all([
      get('branches/main'),
      get(`actions/runs?head_sha=${sha}&event=push&per_page=100`),
    ])
    if (main.commit.sha !== sha || event.workflow_run?.head_sha !== sha) return
    if (main.protected !== true) throw new Error('GitHub no confirma la protección de main')
    const readiness = deliveryReadiness(event, repository, sha, data.workflow_runs)
    if (readiness === 'rejected') throw new Error('CI o Security no acredita este SHA en main')
    if (readiness === 'ready') {
      appendFileSync(process.env.GITHUB_OUTPUT, `eligible=true\nsha=${sha}\n`)
      return
    }
    if (attempt < 18) await delay(10_000)
  }
  throw new Error('Se agotó la espera de los controles de main')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await approveDelivery()
  } catch (error) {
    const reason = error instanceof Error ? error.message : ''
    const safe =
      /^(GitHub rechazó la consulta [a-z_]+ \(HTTP [1-5][0-9]{2}\)|La revisión de reglas activas de main no coincide|GitHub no acredita una PR integrada con este SHA|GitHub no confirma la protección de main|CI o Security no acredita este SHA en main|Se agotó la espera de los controles de main)$/.test(
        reason,
      )
    process.stderr.write(safe ? reason : 'No se acreditaron los controles de publicación')
    process.exitCode = 1
  }
}
