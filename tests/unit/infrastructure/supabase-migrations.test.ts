import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  AUTH_UID_OCCURRENCES,
  NATIVE_AUTH_GRANT,
  SUPABASE_DEFAULT_PRIVILEGES,
  SUPABASE_IDENTITY_BRIDGE,
  supabaseMigration,
} from '@/infrastructure/supabase/migrations'

const root = new URL('../../../db/migrations/', import.meta.url)
const identity = '20261212231000_identity.sql'
describe('adaptación de la identidad Supabase', () => {
  it('solo adapta las llamadas inventariadas de identidad y la delegación de plataforma', () => {
    let count = 0
    for (const name of readdirSync(root).filter((file) => file.endsWith('.sql'))) {
      const sql = readFileSync(new URL(name, root), 'utf8')
      let result = supabaseMigration(name, sql)
      if (name === identity) {
        expect(result.startsWith(SUPABASE_DEFAULT_PRIVILEGES)).toBe(true)
        expect(result).toContain(SUPABASE_IDENTITY_BRIDGE)
        result = result
          .slice(SUPABASE_DEFAULT_PRIVILEGES.length)
          .replace(SUPABASE_IDENTITY_BRIDGE, () => NATIVE_AUTH_GRANT)
      }
      const calls = result.match(/private\.platform_subject\(\)/g)?.length ?? 0
      expect(calls).toBe(AUTH_UID_OCCURRENCES[name] ?? 0)
      count += calls
      expect(result.replaceAll('private.platform_subject()', 'auth.uid()')).toBe(sql)
    }
    expect(count).toBe(12)
  })
  it('falla ante llamadas nuevas o un bootstrap distinto', () => {
    expect(() => supabaseMigration(identity, 'otra definición')).toThrow('identidad')
    expect(() => supabaseMigration('nueva.sql', 'select auth.uid()')).toThrow('identidad')
  })
})
