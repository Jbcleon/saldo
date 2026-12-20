import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function eligible(event, repository, mainSha, runs) {
  const run = event.workflow_run
  if (
    !/^[a-f0-9]{40}$/.test(mainSha) ||
    !run ||
    run.head_sha !== mainSha ||
    run.event !== 'push' ||
    run.head_branch !== 'main' ||
    run.head_repository?.full_name !== repository ||
    event.repository?.full_name !== repository ||
    !['CI', 'Security'].includes(run.name)
  )
    return false
  return ['.github/workflows/ci.yml', '.github/workflows/security.yml'].every((path) => {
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
    return candidates[0]?.status === 'completed' && candidates[0]?.conclusion === 'success'
  })
}
export function protectionReady(rules, sets) {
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
          s.id === id && s.enforcement === 'active' && Array.isArray(s.bypass_actors) && s.bypass_actors.length === 0,
      ),
    )
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const repository = process.env.GITHUB_REPOSITORY
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw Error()
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    const get = async (path) => {
      const r = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
        headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      })
      if (!r.ok) throw Error()
      return r.json()
    }
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error()
    const main = await get('branches/main')
    const rules = await get('rules/branches/main')
    const sets = await Promise.all([...new Set(rules.map((r) => r.ruleset_id))].map((id) => get(`rulesets/${id}`)))
    const data = await get(`actions/runs?head_sha=${sha}&event=push&per_page=100`)
    const ready =
      main.commit.sha === sha &&
      main.protected === true &&
      protectionReady(rules, sets) &&
      eligible(event, repository, sha, data.workflow_runs)
    appendFileSync(process.env.GITHUB_OUTPUT, `eligible=${ready}\nsha=${ready ? sha : ''}\n`)
  } catch {
    process.stderr.write('No se acreditaron los controles de publicación')
    process.exitCode = 1
  }
}
