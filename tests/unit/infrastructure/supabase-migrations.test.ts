import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SUPABASE_DEFAULT_PRIVILEGES, supabaseMigration } from '@/infrastructure/supabase/migrations'

const root = new URL('../../../db/migrations/', import.meta.url)
const identity = '20261212231000_identity.sql'
describe('adaptación de la identidad Supabase', () => {
  it('solo adapta dos comparaciones UUID/texto y conserva todo el resto del SQL', () => {
    for (const name of readdirSync(root).filter((file) => file.endsWith('.sql'))) {
      const sql = readFileSync(new URL(name, root), 'utf8')
      const result = supabaseMigration(name, sql)
      if (name === identity) {
        expect(result.match(/auth.uid\(\)::text/g)).toHaveLength(2)
        expect(result.startsWith(SUPABASE_DEFAULT_PRIVILEGES)).toBe(true)
        expect(result.slice(SUPABASE_DEFAULT_PRIVILEGES.length).replaceAll('auth.uid()::text', 'auth.uid()')).toBe(sql)
      } else expect(result).toBe(sql)
    }
  })

  it('falla si cambia la base que se espera adaptar', () => {
    expect(() => supabaseMigration(identity, 'otra definición')).toThrow('identidad')
  })
})
