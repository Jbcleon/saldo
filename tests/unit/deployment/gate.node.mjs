import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliveryReadiness, mergedThroughMain, protectionReady } from '../../../ops/deployment/gate.mjs'

const sha = 'a'.repeat(40),
  repo = 'fixture/saldo'
const run = {
  head_sha: sha,
  event: 'push',
  head_branch: 'main',
  head_repository: { full_name: repo },
  name: 'CI',
  conclusion: 'success',
}
const event = { workflow_run: run, repository: { full_name: repo } }
const runs = ['ci', 'security'].map((n, i) => ({
  ...run,
  id: i + 1,
  path: `.github/workflows/${n}.yml`,
  status: 'completed',
  conclusion: 'success',
}))
test('solo main del mismo repositorio con ambos controles aprobados', () =>
  assert.equal(deliveryReadiness(event, repo, sha, runs), 'ready'))
for (const patch of [
  { event: 'pull_request' },
  { name: 'Security' },
  { conclusion: 'failure' },
  { head_branch: 'development' },
  { head_sha: 'b'.repeat(40) },
  { head_repository: { full_name: 'other/saldo' } },
])
  test(`rechaza contexto distinto ${JSON.stringify(patch)}`, () =>
    assert.equal(deliveryReadiness({ ...event, workflow_run: { ...run, ...patch } }, repo, sha, runs), 'rejected'))
test('no basta un control', () => assert.equal(deliveryReadiness(event, repo, sha, runs.slice(0, 1)), 'waiting'))
test('un reintento fallido invalida el éxito previo', () =>
  assert.equal(
    deliveryReadiness(event, repo, sha, [...runs, { ...runs[0], id: 99, conclusion: 'failure' }]),
    'rejected',
  ))
test('no acepta un estado pendiente', () =>
  assert.equal(deliveryReadiness(event, repo, sha, [runs[0], { ...runs[1], status: 'in_progress' }]), 'waiting'))

const rules = [
  { type: 'pull_request', ruleset_id: 1 },
  { type: 'deletion', ruleset_id: 1 },
  { type: 'non_fast_forward', ruleset_id: 1 },
  {
    type: 'required_status_checks',
    ruleset_id: 1,
    parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: ['quality', 'integration', 'e2e', 'codeql', 'dependency-review'].map((context) => ({
        context,
      })),
    },
  },
]
const revision = '2026-12-12T19:48:48Z'
const audited = { 1: revision }
const sets = [{ id: 1, enforcement: 'active', updated_at: revision }]
test('admite ruleset activo revisado con token de solo lectura', () =>
  assert.equal(protectionReady(rules, sets, audited), true))
test('acepta la misma revisión que GitHub expresa con otro huso horario', () =>
  assert.equal(protectionReady(rules, [{ ...sets[0], updated_at: '2026-12-12T16:48:48-03:00' }], audited), true))
test('rechaza un ruleset modificado desde la revisión sin excepciones', () =>
  assert.equal(protectionReady(rules, sets, {}), false))
test('rechaza bypass de reglas cuando la API lo muestra', () =>
  assert.equal(
    protectionReady(rules, [{ ...sets[0], bypass_actors: [{ actor_type: 'RepositoryRole' }] }], audited),
    false,
  ))
test('rechaza regla sin checks estrictos', () => assert.equal(protectionReady(rules.slice(0, 3), sets, audited), false))
test('solo admite el SHA exacto de una PR integrada a main en el repositorio', () => {
  const merged = {
    merged_at: revision,
    state: 'closed',
    merge_commit_sha: sha,
    base: { ref: 'main', repo: { full_name: repo } },
  }
  assert.equal(mergedThroughMain([merged], repo, sha), true)
  assert.equal(mergedThroughMain([{ ...merged, merged_at: null }], repo, sha), false)
  assert.equal(mergedThroughMain([merged], repo, 'b'.repeat(40)), false)
})
