// Base de desarrollo en Docker, solo en este equipo y con datos sintéticos. Se puede repetir: aplica lo que falte.
// `--reset` borra su contenido y la crea de nuevo. Con `SALDO_DATABASE_URL` en otro puerto usa un contenedor aparte, para
// que dos worktrees no compartan la base. Con `--escenario` prepara una base propia con seis meses de movimientos
// inventados, y deja documentos y correos ficticios para importarlos; nunca los mezcla con los de `saldo_local`.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { LOCAL_DATABASE_URL, LOCAL_SUBJECT, requireLoopback } from '../../src/infrastructure/runtime.ts'
import { publishQuotes, seedOwner } from './seed.mjs'

// La misma imagen que usa CI.
const IMAGE = 'postgres:17.12-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67'
const ADMIN = 'saldo_admin'
const MIGRATOR = 'saldo_migrator'

const scenario = process.argv.includes('--escenario')
const empty = process.argv.includes('--sin-datos')
if (scenario && empty) throw new Error('--sin-datos no se combina con --escenario')
const SUFFIX = '_escenario'
const fallback = scenario ? `${LOCAL_DATABASE_URL}${SUFFIX}` : LOCAL_DATABASE_URL

const target = new URL(
  requireLoopback('SALDO_DATABASE_URL', process.env.SALDO_DATABASE_URL || fallback, ['postgresql:']),
)
const database = target.pathname.slice(1)
// El nombre entra en sentencias SQL y `--reset` borra esa base: nunca una que no sea de este script.
if (!/^saldo_local(_[a-z0-9]+)?$/.test(database)) throw new Error('La base local debe llamarse saldo_local')
// El escenario y los datos propios nunca comparten base.
if (database.endsWith(SUFFIX) !== scenario) {
  throw new Error(`--escenario usa una base terminada en ${SUFFIX}, y solo él puede usarla`)
}
const isDefault = target.port === new URL(LOCAL_DATABASE_URL).port
const CONTAINER = isDefault ? 'saldo-local' : `saldo-local-${target.port}`
const reset = process.argv.includes('--reset')

const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

function startContainer() {
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
    throw new Error('Docker no está disponible. Ábrelo y vuelve a ejecutar pnpm db:local')
  }
  const state = docker('ps', '-a', '--filter', `name=^/${CONTAINER}$`, '--format', '{{.State}}')
  if (state === 'running') return
  if (state !== '') {
    docker('start', CONTAINER)
    return
  }
  // Sin contraseña: solo se publica en la interfaz local.
  const publish = `127.0.0.1:${target.port}:5432`
  docker(
    ...['run', '-d', '--name', CONTAINER, '-p', publish, '-v', `${CONTAINER}:/var/lib/postgresql/data`],
    ...['-e', `POSTGRES_USER=${ADMIN}`, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', IMAGE],
  )
}

async function connect(name) {
  const url = new URL(target)
  url.username = ADMIN
  url.pathname = `/${name}`
  for (let attempt = 1; ; attempt++) {
    const client = new Client({ connectionString: url.href })
    try {
      await client.connect()
      return client
    } catch (error) {
      await client.end().catch(() => {})
      if (attempt === 60) throw error
      await wait(500)
    }
  }
}

async function transaction(client, run) {
  await client.query('begin')
  try {
    const result = await run()
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}

async function prepareDatabase() {
  const root = await connect('postgres')
  try {
    if (reset) await root.query(`drop database if exists ${database} with (force)`)
    const { rowCount } = await root.query('select from pg_database where datname = $1', [database])
    if (rowCount === 0) await root.query(`create database ${database}`)
  } finally {
    await root.end()
  }
}

const read = (path) => readFileSync(new URL(`../../db/${path}`, import.meta.url), 'utf8')

/** Aplica en orden lo pendiente. Una migración ya aplicada que cambió no se puede corregir sola: hay que recrear la base. */
async function migrate(client) {
  await client.query('create schema if not exists local')
  await client.query('create table if not exists local.applied (name text primary key, sha256 text not null)')
  const { rows } = await client.query('select name, sha256 from local.applied')
  const applied = new Map(rows.map((row) => [row.name, row.sha256]))
  const migrations = readdirSync(new URL('../../db/migrations/', import.meta.url)).filter((file) =>
    file.endsWith('.sql'),
  )
  const files = ['local/platform.sql', ...migrations.sort().map((file) => `migrations/${file}`)]
  let count = 0
  for (const file of files) {
    const sql = read(file)
    const sha256 = createHash('sha256').update(sql).digest('hex')
    if (applied.has(file)) {
      if (applied.get(file) === sha256) continue
      throw new Error(`${file} cambió después de aplicarse. Ejecuta pnpm db:local --reset`)
    }
    await transaction(client, async () => {
      // Como en un servicio administrado, migra un rol sin superusuario.
      if (file !== 'local/platform.sql') await client.query(`set local session authorization ${MIGRATOR}`)
      await client.query(sql)
      await client.query('set local session authorization default')
      await client.query('insert into local.applied (name, sha256) values ($1, $2)', [file, sha256])
    })
    count++
  }
  return count
}

async function provisionOwner(client) {
  const { rowCount } = await client.query(
    'select from private.identity_links where subject = $1 and revoked_at is null',
    [LOCAL_SUBJECT],
  )
  if (rowCount > 0) return
  await transaction(client, async () => {
    await client.query(`set local session authorization ${MIGRATOR}`)
    await client.query('select private.provision_owner($1, $2, $3)', [LOCAL_SUBJECT, 'CLP', 'Desarrollo local'])
  })
}

/**
 * El escenario se arma alrededor del día en que se creó, que queda guardado: si se interrumpe, repetirlo lo completa sin
 * duplicar nada. Terminado, no se vuelve a tocar, para no deshacer lo que se cambió a mano.
 */
async function prepareScenario(client) {
  await client.query('create table if not exists local.scenario (today date primary key, finished_at timestamptz)')
  await client.query(
    `insert into local.scenario (today) select (now() at time zone 'America/Santiago')::date
     where not exists (select from local.scenario)`,
  )
  const { rows } = await client.query('select today::text, finished_at from local.scenario')
  const [{ today, finished_at: finishedAt }] = rows
  if (finishedAt === null) {
    await import('./typescript.mjs')
    const { closeLocalSessions, openLocalSession } = await import('../../src/infrastructure/local/session.ts')
    const { loadScenario } = await import('./scenario.ts')
    try {
      const session = openLocalSession(target.href)
      await loadScenario(session, today)
      await writeSamples(session, today)
    } finally {
      await closeLocalSessions()
    }
    await client.query('update local.scenario set finished_at = now()')
  }
  console.log(`Escenario al ${today}. Para armarlo de nuevo con la fecha de hoy: pnpm db:local --escenario --reset`)
  console.log(`Inicia la aplicación con SALDO_DATABASE_URL=${target.href} pnpm dev:local`)
}

/** Documentos y correos inventados para probar la importación. Quedan fuera de Git. */
async function writeSamples(session, today) {
  const { samplesFor } = await import('../ingestion/samples.ts')
  const { MAILBOX_FILE, SAMPLES_FOLDER } = await import('../../src/infrastructure/local/mailbox.ts')
  const root = new URL('../../', import.meta.url)
  const { files, mails } = await samplesFor(session, today)
  mkdirSync(new URL(`${SAMPLES_FOLDER}/`, root), { recursive: true })
  for (const { name, bytes } of files) writeFileSync(new URL(`${SAMPLES_FOLDER}/${name}`, root), bytes)
  writeFileSync(new URL(MAILBOX_FILE, root), JSON.stringify(mails, null, 2))
  console.log(`Documentos y correos ficticios en ${SAMPLES_FOLDER}`)
}

startContainer()
await prepareDatabase()
const client = await connect(database)
try {
  const count = await migrate(client)
  if (empty) {
    console.log('Esquema preparado sin agregar datos. Restaurar exige que la base siga vacía.')
  } else {
    await provisionOwner(client)
    await transaction(client, () => publishQuotes(client, MIGRATOR))
    const seeded = await transaction(client, () => seedOwner(client, LOCAL_SUBJECT, { accounts: !scenario }))
    console.log(`Base local lista en ${target.host}/${database}. Migraciones aplicadas ahora: ${count}`)
    console.log(`Datos sintéticos creados ahora: ${seeded.categories} categorías y ${seeded.accounts} cuentas`)
    if (scenario) await prepareScenario(client)
    else console.log('Inicia la aplicación con pnpm dev:local')
  }
} finally {
  await client.end()
}
