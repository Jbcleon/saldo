import { createHash } from 'node:crypto'

/** Última migración admitida por el snapshot publicado; CI comprueba su correspondencia. */
export const BACKUP_SCHEMA_VERSION = '20261228050000_expense_report_backup_version.sql'

/** Conexión administrativa a PostgreSQL. `pg` la cumple; nunca es la sesión de un usuario. */
export interface SqlClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

/** En orden de dependencias. `units` no se respalda: la crea la migración. */
export const BACKUP_TABLES = [
  'public.official_quotes',
  'public.owners',
  'private.identity_links',
  'public.space_preferences',
  'public.connections',
  'private.commands',
  'private.deleted_accounts',
  'private.deleted_account_entries',
  'public.reviews',
  'public.review_dismissals',
  'public.audit_events',
  'public.accounts',
  'public.opening_declarations',
  'public.journal_entries',
  'public.postings',
  'public.categories',
  'public.classifications',
  'public.classification_splits',
  'public.card_terms',
  'public.card_statements',
  'public.installment_plans',
  'public.closing_payment_answers',
  'public.recurrences',
  'public.recurrence_versions',
  'public.recurrence_ends',
  'public.occurrence_resolutions',
  'public.goals',
  'public.goal_versions',
  'public.goal_statuses',
  'public.goal_reserves',
  'public.loan_schedules',
  'public.loan_installments',
  'public.loan_settlements',
  'public.loan_settlement_entries',
  'public.planning_horizons',
  'public.import_batches',
  'public.import_records',
  'public.import_decisions',
  'public.source_links',
  'public.category_rules',
  'public.sync_runs',
  'public.sync_results',
  'public.detected_imports',
  'public.detection_receipts',
  'public.statement_history',
  'public.statement_categories',
  'public.statement_corrections',
] as const
const TABLES = BACKUP_TABLES
const REFERENCE_TABLES = ['public.units']

type Manifest = { format: 1; schema: string; tables: { name: string; sha256: string }[] }

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** Un respaldo que omite una tabla nueva falla al crearse, no al restaurarse. */
async function assertComplete(client: SqlClient) {
  const { rows } = await client.query(
    `select format('%s.%s', relnamespace::regnamespace, relname) as name from pg_class
     where relkind in ('r', 'p') and relnamespace in ('public'::regnamespace, 'private'::regnamespace)`,
  )
  const known = new Set<string>([...TABLES, ...REFERENCE_TABLES])
  const missing = rows.map((row) => String(row.name)).filter((name) => !known.has(name))
  if (missing.length > 0) throw new Error(`Tablas sin respaldo: ${missing.join(', ')}`)
}

/** PostgreSQL serializa y JavaScript no interpreta el contenido: ningún `bigint` pasa por `number`. */
async function readTable(client: SqlClient, name: string): Promise<string> {
  const { rows } = await client.query(
    `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text collate "C"), '[]')::text as content from ${name} t`,
  )
  return String(rows[0]?.content)
}

async function transaction<T>(client: SqlClient, mode: string, run: () => Promise<T>): Promise<T> {
  await client.query(`begin ${mode}`)
  try {
    // Los instantes se escriben igual en cualquier servidor.
    await client.query(`set local timezone = 'UTC'`)
    // Si RLS ocultaría filas al rol, la consulta falla en lugar de devolver un resultado incompleto.
    await client.query('set local row_security = off')
    const result = await run()
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}

/**
 * Exporta todos los datos desde una única instantánea: una línea con el manifiesto y una por tabla. `schema` identifica
 * la última migración aplicada. El resultado contiene datos financieros sin cifrar: quien lo guarde debe cifrarlo.
 */
export const exportData = (client: SqlClient, schema: string): Promise<string> =>
  transaction(client, 'isolation level repeatable read read only', async () => {
    await assertComplete(client)
    const contents: string[] = []
    for (const name of TABLES) contents.push(await readTable(client, name))
    const tables = TABLES.map((name, index) => ({ name, sha256: sha256(contents[index] ?? '') }))
    const manifest: Manifest = { format: 1, schema, tables }
    return [JSON.stringify(manifest), ...contents].join('\n')
  })

/**
 * Restaura en una base vacía con las mismas migraciones. Todo ocurre en una transacción: verifica la integridad antes de
 * escribir, aplica todas las restricciones, vuelve a leer cada tabla para compararla con el respaldo y recalcula la
 * historia contable completa.
 *
 * Las huellas del manifiesto detectan daños accidentales, no a quien pueda rehacerlas: el archivo no prueba su origen. Eso
 * le corresponde al cifrado autenticado, con una clave que no viaje junto al respaldo.
 *
 * Las identidades se restauran como estaban. Si Auth es nuevo, nadie tiene acceso hasta autorizar un vínculo con
 * `private.relink_owner`.
 */
export async function restoreData(client: SqlClient, backup: string, schema: string): Promise<void> {
  const [header = '', ...contents] = backup.split('\n')
  const manifest = JSON.parse(header) as Manifest
  if (manifest.format !== 1 || manifest.schema !== schema) throw new Error('El respaldo es de otra versión del esquema')
  const intact =
    contents.length === TABLES.length &&
    TABLES.every(
      (name, i) => manifest.tables[i]?.name === name && manifest.tables[i]?.sha256 === sha256(contents[i] ?? ''),
    )
  if (!intact) throw new Error('El respaldo está incompleto o alterado')

  await transaction(client, '', async () => {
    await assertComplete(client)
    for (const name of TABLES) {
      const { rows } = await client.query(`select exists (select from ${name}) as used`)
      if (rows[0]?.used !== false) throw new Error(`La base de destino ya tiene datos en ${name}`)
    }
    for (const [index, name] of TABLES.entries()) {
      const { rows } = await client.query(
        `select string_agg(quote_ident(attname), ', ' order by attnum) as columns from pg_attribute
         where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = ''`,
        [name],
      )
      const columns = String(rows[0]?.columns)
      await client.query(
        `insert into ${name} (${columns}) select ${columns} from jsonb_populate_recordset(null::${name}, $1::jsonb)`,
        [contents[index]],
      )
    }
    await client.query('set constraints all immediate')
    for (const [index, name] of TABLES.entries()) {
      if ((await readTable(client, name)) !== contents[index]) throw new Error(`${name} no quedó igual al respaldo`)
    }
    // Las tablas recién llenadas no tienen estadísticas, y sin ellas la verificación tarda mucho más.
    await client.query(`analyze ${TABLES.join(', ')}`)
    await client.query('select private.verify_ledger()')
  })
}
