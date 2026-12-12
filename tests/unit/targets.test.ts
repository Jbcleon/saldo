import { afterEach, expect, it, vi } from 'vitest'
import { requireLocalTarget } from '../support/targets'

afterEach(() => vi.unstubAllEnvs())

it.each([
  ['postgresql://u@localhost:5432/saldo_test', true],
  ['postgresql://u@127.0.0.1:5432/saldo_test', true],
  ['postgresql://u@db.example.com:5432/saldo_test', false],
  ['postgresql://u@localhost.example.com/saldo_test', false],
  ['postgresql://u@localhost/saldo_test?host=db.example.com', false],
  ['https://localhost/saldo_test', false],
  ['', false],
])('%s → %s', (url, allowed) => {
  vi.stubEnv('TARGET', url)
  const check = () => requireLocalTarget('TARGET', ['postgresql:'])
  if (allowed) expect(check()).toBe(url)
  else expect(check).toThrow()
})
