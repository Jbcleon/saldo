import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

describe('runner real de respaldo', () => {
  it('arranca con Node sin compilación y rechaza una configuración ausente sin red ni secretos', () => {
    const run = spawnSync(process.execPath, ['scripts/backup/run.mjs'], {
      cwd: process.cwd(),
      env: { NODE_ENV: 'test', NODE_NO_WARNINGS: '1' },
      encoding: 'utf8',
      timeout: 10000,
    })
    expect(run.error).toBeUndefined()
    expect(run.status).toBe(1)
    expect(run.stdout).toBe('')
    expect(run.stderr.trim()).toBe('No se completó el respaldo. Revisar el monitor y el registro operativo privado.')
  })
})
