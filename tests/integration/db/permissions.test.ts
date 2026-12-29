import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERROR_CODES, PRODUCT_CLASS, SYSTEM_ACCOUNTS, UNITS } from '@/contracts'
import { createDatabase, migrationFiles, migrationSql, type TestDatabase } from './harness'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
})
afterAll(() => db.drop())

const names = (rows: { name: string }[]) => rows.map(({ name }) => name)

/**
 * Matriz completa. Lo que no aparece está prohibido, también para tablas y funciones futuras: la prueba compara el
 * catálogo entero, así que un permiso nuevo falla hasta declararlo aquí.
 */
const TABLE_PRIVILEGES: Record<string, Record<string, string>> = {
  anon: {},
  service_role: {},
  authenticated: {
    'private.visible_statement_history': 'SELECT',
    'public.accounts': 'SELECT',
    'public.audit_events': 'SELECT',
    'public.card_statements': 'SELECT',
    'public.card_terms': 'SELECT',
    'public.categories': 'SELECT',
    'public.category_rules': 'SELECT',
    'public.classification_splits': 'SELECT',
    'public.classifications': 'SELECT',
    'public.closing_payment_answers': 'SELECT',
    'public.connections': 'SELECT',
    'public.detected_imports': 'SELECT',
    'public.detection_receipts': 'SELECT',
    'public.goal_reserves': 'SELECT',
    'public.goal_statuses': 'SELECT',
    'public.goal_versions': 'SELECT',
    'public.goals': 'SELECT',
    'public.import_batches': 'SELECT',
    'public.import_decisions': 'SELECT',
    'public.import_records': 'SELECT',
    'public.installment_plans': 'SELECT',
    'public.journal_entries': 'SELECT',
    'public.loan_installments': 'SELECT',
    'public.loan_schedules': 'SELECT',
    'public.loan_settlement_entries': 'SELECT',
    'public.loan_settlements': 'SELECT',
    'public.occurrence_resolutions': 'SELECT',
    'public.official_quotes': 'SELECT',
    'public.opening_declarations': 'SELECT',
    'public.owners': 'SELECT',
    'public.planning_horizons': 'SELECT',
    'public.postings': 'SELECT',
    'public.recurrence_ends': 'SELECT',
    'public.recurrence_versions': 'SELECT',
    'public.recurrences': 'SELECT',
    'public.review_dismissals': 'SELECT',
    'public.reviews': 'SELECT',
    'public.source_links': 'SELECT',
    'public.space_preferences': 'SELECT',
    'public.statement_categories': 'SELECT',
    'public.statement_corrections': 'SELECT',
    'public.statement_history': 'SELECT',
    'public.sync_results': 'SELECT',
    'public.sync_runs': 'SELECT',
    'public.units': 'SELECT',
  },
  saldo_ledger: {
    'private.commands': 'SELECT, INSERT, UPDATE (response)',
    'private.deleted_account_entries': 'SELECT, INSERT',
    'private.deleted_accounts': 'SELECT, INSERT',
    'private.identity_links': 'SELECT, INSERT',
    // Solo la fecha de cierre, y el trigger impide cambiarla después.
    'public.accounts': 'SELECT, INSERT, UPDATE (closed_on), DELETE',
    'public.audit_events': 'SELECT, INSERT',
    'public.card_statements': 'SELECT, INSERT',
    'public.card_terms': 'SELECT, INSERT',
    'public.categories': 'SELECT, INSERT (name, owner_id, parent_id), UPDATE (archived_at, name)',
    'public.category_rules': 'SELECT, INSERT',
    'public.classification_splits': 'SELECT, INSERT, DELETE',
    'public.classifications': 'SELECT, INSERT, DELETE',
    'public.closing_payment_answers': 'SELECT, INSERT',
    'public.connections': 'SELECT, INSERT (label, owner_id, provider, source)',
    'public.detected_imports': 'SELECT',
    'public.detection_receipts': 'SELECT, INSERT',
    'public.goal_reserves': 'SELECT, INSERT',
    'public.goal_statuses': 'SELECT, INSERT',
    'public.goal_versions': 'SELECT, INSERT',
    'public.goals': 'SELECT, INSERT',
    'public.import_batches': 'SELECT, INSERT',
    'public.import_decisions': 'SELECT, INSERT',
    'public.import_records': 'SELECT, INSERT',
    'public.installment_plans': 'SELECT, INSERT',
    'public.journal_entries': 'SELECT, INSERT, DELETE',
    'public.loan_installments': 'SELECT, INSERT',
    'public.loan_schedules': 'SELECT, INSERT',
    'public.loan_settlement_entries': 'SELECT, INSERT',
    'public.loan_settlements': 'SELECT, INSERT',
    'public.occurrence_resolutions': 'SELECT, INSERT',
    'public.official_quotes': 'SELECT',
    'public.opening_declarations': 'SELECT, INSERT, DELETE',
    'public.owners': 'SELECT, INSERT',
    'public.planning_horizons': 'SELECT, INSERT',
    'public.postings': 'SELECT, INSERT, DELETE',
    'public.recurrence_ends': 'SELECT, INSERT',
    'public.recurrence_versions': 'SELECT, INSERT',
    'public.recurrences': 'SELECT, INSERT',
    'public.review_dismissals': 'SELECT, INSERT',
    'public.reviews': 'SELECT, INSERT',
    'public.source_links': 'SELECT, INSERT',
    'public.space_preferences': 'SELECT, INSERT',
    'public.statement_categories': 'SELECT, INSERT',
    'public.statement_corrections': 'SELECT',
    'public.statement_history': 'SELECT',
    'public.sync_results': 'SELECT, INSERT',
    'public.sync_runs': 'SELECT, INSERT',
    'public.units': 'SELECT',
  },
}

const COMMANDS = [
  'read_detections',
  'acknowledge_detection',
  'initialize_space',
  'require_space_mfa',
  'read_space',
  'export_space',
  'answer_closing_payment',
  'archive_category',
  'classify_entry',
  'classify_statement_expense',
  'close_account',
  'delete_unused_account',
  'delete_isolated_account',
  'create_category',
  'end_recurrence',
  'enqueue_review',
  'finish_sync',
  'link_source_account',
  'open_account',
  'post_journal_entry',
  'receive_import',
  'record_balance_cut',
  'record_opening',
  'record_statement',
  'recorded_entry',
  'rename_category',
  'resolve_import_record',
  'resolve_occurrence',
  'resolve_review',
  'reverse_journal_entry',
  'save_category_rule',
  'save_goal',
  'save_recurrence',
  'set_card_terms',
  'set_goal_status',
  'set_installment_plan',
  'set_loan_schedule',
  'set_planning_horizon',
  'set_reserve',
  'settle_loan_installment',
  'start_sync',
]

/** Lecturas que necesitan ver claves o vínculos que la app no puede leer. Solo entregan lo del propietario. */
const STATES = ['current_owner', 'entry_records', 'import_states', 'list_balance_cuts', 'review_states']

describe('matriz de permisos', () => {
  it.each(Object.entries(TABLE_PRIVILEGES))('tablas de %s', async (role, expected) => {
    const { rows } = await db.admin.query(
      `with tables as (
         select oid, format('%s.%s', relnamespace::regnamespace, relname) as name from pg_class
         where relkind in ('r', 'p', 'v', 'm') and relnamespace in ('public'::regnamespace, 'private'::regnamespace)
       ), granted as (
         select t.name, o.ordinal, case
           when has_table_privilege($1, t.oid, o.privilege) then o.privilege
           when o.privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             and has_any_column_privilege($1, t.oid, o.privilege) then o.privilege || ' (' || (
               select string_agg(attname, ', ' order by attname) from pg_attribute
               where attrelid = t.oid and attnum > 0 and has_column_privilege($1, t.oid, attnum, o.privilege)
             ) || ')'
         end as privilege
         from tables t cross join unnest(array[
           'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'
         ]) with ordinality o (privilege, ordinal)
       )
       select name, string_agg(privilege, ', ' order by ordinal) as privileges
       from granted where privilege is not null group by name order by name`,
      [role],
    )
    expect(Object.fromEntries(rows.map((row) => [row.name, row.privileges]))).toEqual(expected)
  })

  const QUERIES = [
    'card_basis',
    'expense_report',
    'get_account',
    'get_entry',
    'get_entry_detail',
    'get_import_record',
    'get_review',
    'get_statement_expense',
    'import_basis',
    'list_accounts',
    'list_balance_cuts',
    'list_categories',
    'list_categorized_statement_history',
    'list_movements',
    'list_statement_history',
    'list_reviews',
    'operation_basis',
    'overview_basis',
    'planning_basis',
    'quote_basis',
    'statement_expenses_by_category',
    'statement_history_totals',
    'trend_basis',
  ]
  const READ_HELPERS = [
    'accounts_on',
    'applicable_quotes',
    'applied_quote',
    'category_json',
    'connection_json',
    'convert_amount',
    'current_goals',
    'current_horizon',
    'current_links',
    'current_plans',
    'current_reserves',
    'current_rules',
    'current_schedules',
    'entry_detail',
    'entry_json',
    'entry_origins',
    'fail',
    'goal_json',
    'goal_status',
    'import_record_json',
    'in_range',
    'instant',
    'latest_run',
    'latest_sync',
    'loan_schedule_json',
    'money_json',
    'month_day',
    'movement_of',
    'movement_page',
    'occurrence_dates',
    'opening_known',
    'opening_recorded',
    'optional_money',
    'period_totals',
    'plans_of',
    'position_of',
    'quote_json',
    'read_integer',
    'recurrence_end',
    'recurrence_terms',
    'recurrence_terms_json',
    'refunded_json',
    'refunded_of',
    'require_owner',
    'resolution_json',
    'resolved_occurrences',
    'review_json',
    'rule_json',
    'settled_installments',
    'since_closing',
    'sync_running',
    'unlinked_movements',
  ]
  it.each([
    ['anon', [], []],
    ['service_role', [], []],
    ['authenticated', [...COMMANDS, ...QUERIES], [...COMMANDS, ...READ_HELPERS, ...STATES]],
  ])('funciones de %s', async (role, published, internal) => {
    for (const [schema, expected] of [
      ['public', published],
      ['private', internal],
    ] as const) {
      const { rows } = await db.admin.query(
        `select proname as name from pg_proc where pronamespace = $2::regnamespace and has_function_privilege($1, oid, 'execute')`,
        [role, schema],
      )
      expect(names(rows).sort()).toEqual([...expected].sort())
    }
  })

  it('solo el administrador puede crear o volver a vincular propietarios, o recorrer la historia de todos', async () => {
    for (const role of ['anon', 'authenticated', 'service_role', 'saldo_ledger']) {
      const { rows } = await db.admin.query(
        `select proname as name from pg_proc where proname in ('provision_owner', 'relink_owner', 'verify_ledger',
           'verify_entries', 'verify_planning', 'verify_closing_payments', 'verify_imports', 'publish_command', 'protect_history')
         and has_function_privilege($1, oid, 'execute')`,
        [role],
      )
      expect(rows).toEqual([])
    }
  })
})

describe('estructura de seguridad', () => {
  it('toda tabla tiene RLS y cada política nombra a sus roles', async () => {
    const { rows: open } = await db.admin.query(
      `select relname as name from pg_class where relkind = 'r' and not relrowsecurity
       and relnamespace in ('public'::regnamespace, 'private'::regnamespace)`,
    )
    expect(open).toEqual([])
    const { rows: loose } = await db.admin.query(
      `select tablename as name from pg_policies where 'public' = any (roles)
       or (coalesce(qual, with_check) = 'true' and tablename not in ('units', 'official_quotes'))`,
    )
    expect(loose).toEqual([])
  })

  it('solo los comandos, las consultas por clave y la resolución de identidad elevan privilegios, con un rol mínimo', async () => {
    const { rows } = await db.admin.query(
      `select format('%s.%s', pronamespace::regnamespace, proname) as name, proowner::regrole::text as owner
       from pg_proc where prosecdef and pronamespace in ('public'::regnamespace, 'private'::regnamespace)
       order by proname`,
    )
    expect(rows).toEqual(
      [
        ...[...COMMANDS, ...STATES].map((name) => ({ name: `private.${name}`, owner: 'saldo_ledger' })),
        ...(process.env.SALDO_TEST_PROVIDER === 'supabase'
          ? [{ name: 'private.platform_subject', owner: 'saldo_migrator' }]
          : []),
      ].sort((a, b) => a.name.localeCompare(b.name)),
    )
    const { rows: role } = await db.admin.query(
      `select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit,
         has_schema_privilege(oid, 'public', 'create') or has_schema_privilege(oid, 'private', 'create') as creates,
         exists (select from pg_auth_members where member = pg_roles.oid) as member
       from pg_roles where rolname = 'saldo_ledger'`,
    )
    expect(Object.values(role[0])).toEqual(Array(8).fill(false))
  })

  it('toda función fija un search_path vacío', async () => {
    const { rows } = await db.admin.query(
      `select proname as name from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace)
       and not coalesce(proconfig @> array['search_path=""'], false)`,
    )
    expect(rows).toEqual([])
  })

  it('ninguna clave foránea sale hacia Auth ni propaga borrados', async () => {
    const { rows } = await db.admin.query(
      `select conname as name from pg_constraint where contype = 'f' and connamespace <> 'auth'::regnamespace
       and (confdeltype <> 'a' or confupdtype <> 'a' or confrelid in (
         select oid from pg_class where relnamespace = 'auth'::regnamespace))`,
    )
    expect(rows).toEqual([])
  })

  it('toda clave foránea tiene un índice que empieza por sus columnas', async () => {
    // Las unidades son un catálogo fijo de nueve filas: nunca se borran ni se buscan desde ese lado.
    const { rows } = await db.admin.query(
      `select conrelid::regclass || '.' || conname as name from pg_constraint c
       where contype = 'f' and confrelid <> 'public.units'::regclass and not exists (
         select from pg_index i where i.indrelid = c.conrelid
           and (i.indkey::int2[])[0:0] <@ c.conkey and i.indpred is null
           or i.indrelid = c.conrelid and (i.indkey::int2[])[0:0] <@ c.conkey and c.conkey[1] = i.indkey[0]
       )`,
    )
    expect(rows).toEqual([])
  })
})

describe('equivalencia con los contratos', () => {
  it('unidades y escalas', async () => {
    const { rows } = await db.admin.query('select code, scale, kind from public.units')
    expect(Object.fromEntries(rows.map(({ code, scale, kind }) => [code, { scale, kind }]))).toEqual(UNITS)
  })

  it('clase contable de cada producto y cuenta nominal', async () => {
    const { rows } = await db.admin.query(
      `select pg_get_expr(adbin, adrelid) as expression from pg_attrdef
       where adrelid = 'public.accounts'::regclass and pg_get_expr(adbin, adrelid) like '%opening_balance%'`,
    )
    const classOf = async (column: 'product_kind' | 'system_role', value: string) => {
      const other = column === 'product_kind' ? 'system_role' : 'product_kind'
      const sql = `select ${rows[0].expression} as class from (select $1::text as ${column}, null::text as ${other}) t`
      return (await db.admin.query(sql, [value])).rows[0].class
    }
    for (const [kind, expected] of Object.entries(PRODUCT_CLASS))
      expect(await classOf('product_kind', kind)).toBe(expected)
    for (const [role, expected] of Object.entries(SYSTEM_ACCOUNTS))
      expect(await classOf('system_role', role)).toBe(expected)
    expect(await classOf('product_kind', 'desconocido')).toBeNull()
  })

  it('códigos de error', () => {
    const sql = migrationFiles().map(migrationSql).join('\n')
    const used = new Set([
      ...[...sql.matchAll(/private\.fail\('(\w+)'/g)].map((match) => match[1]),
      ...[...sql.matchAll(/errcode = 'P0001', message = '(\w+)'/g)].map((match) => match[1]),
    ])
    expect(used.size).toBeGreaterThan(10)
    expect([...used].filter((code) => !ERROR_CODES.some((known) => known === code))).toEqual([])
  })
})
