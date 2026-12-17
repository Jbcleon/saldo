import { afterAll, beforeAll, expect, it } from 'vitest'
import { SUPABASE_DEFAULT_PRIVILEGES, SUPABASE_IDENTITY_UPGRADE } from '@/infrastructure/supabase/migrations'
import { createDatabase, type TestDatabase } from './harness'

let db: TestDatabase
let original: Record<string, unknown>[]
const expected = [
  'audit_category',
  'audit_import',
  'current_owner',
  'enqueue_review',
  'record_command',
  'resolve_review',
]
const definitions = () =>
  db.admin.query(
    `select oid, pg_get_functiondef(oid) as definition, proowner, proacl
  from pg_proc where pronamespace='private'::regnamespace and proname=any($1::text[]) order by oid`,
    [expected],
  )
beforeAll(async () => {
  // Perfil del primer adaptador: UUID/texto y grants automáticos resueltos; Auth no delegable.
  // El destino histórico termina antes del alta de espacios de quinta ola.
  db = await createDatabase('20261217220000_spaces.sql', 'supabase', (name, sql) =>
    name.endsWith('_identity.sql')
      ? SUPABASE_DEFAULT_PRIVILEGES + sql.replaceAll('(select auth.uid())', '(select auth.uid()::text)')
      : sql,
  )
  original = (await definitions()).rows
  await db.admin.query('begin')
  await db.admin.query(SUPABASE_IDENTITY_UPGRADE)
  await db.admin.query('commit')
})
afterAll(() => db?.drop())

it('el puente no delega permisos de Auth ni expone información o parámetros', async () => {
  const { rows } = await db.admin.query(`select prosrc, pronargs, prosecdef, provolatile, proconfig,
    has_function_privilege('anon',oid,'execute') as anon,
    has_function_privilege('authenticated',oid,'execute') as authenticated,
    has_function_privilege('service_role',oid,'execute') as service,
    has_function_privilege('saldo_ledger',oid,'execute') as ledger
    from pg_proc where oid='private.platform_subject()'::regprocedure`)
  expect(rows[0]).toMatchObject({
    pronargs: 0,
    prosecdef: true,
    provolatile: 's',
    proconfig: ['search_path=""'],
    anon: false,
    authenticated: false,
    service: false,
    ledger: true,
  })
  expect(rows[0]?.prosrc.trim()).toBe('select auth.uid()::text')
  const permissions = await db.admin.query(`select has_schema_privilege('saldo_ledger','auth','usage') as ledger,
    has_schema_privilege('saldo_migrator','auth','USAGE WITH GRANT OPTION') as migrator,
    has_schema_privilege('saldo_ledger','private','create') as creates`)
  expect(permissions.rows[0]).toEqual({ ledger: false, migrator: false, creates: false })
})

it('actualiza solo llamadas de identidad, conserva propietarios y admite reejecución', async () => {
  const after = (await definitions()).rows
  expect(after).toEqual(
    original.map((row) => ({
      ...row,
      definition: String(row.definition)
        .replaceAll('auth.uid()::text', 'private.platform_subject()')
        .replaceAll('auth.uid()', 'private.platform_subject()'),
    })),
  )
  await db.admin.query('begin')
  await db.admin.query(SUPABASE_IDENTITY_UPGRADE)
  await db.admin.query('commit')
  expect((await definitions()).rows).toEqual(after)
})
