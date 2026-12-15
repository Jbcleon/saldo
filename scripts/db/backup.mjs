// Herramienta administrativa local. No conecta a AWS ni acepta destinos remotos.
// La clave se entrega por archivo privado; nunca por argumento, variable con su valor o log.

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { Client } from 'pg'
import { requireLoopback } from '../../src/infrastructure/runtime.ts'
import './typescript.mjs'

const { newBackupKey, exportEncryptedData, restoreEncryptedData } = await import(
  '../../src/infrastructure/db/encrypted-backup.ts'
)
async function main() {
  const [operation, file, ...extra] = process.argv.slice(2)
  if (!['key', 'export', 'restore'].includes(operation) || !file || extra.length) {
    throw new Error('Uso: pnpm backup:local key|export|restore archivo')
  }
  const keyPath = resolve(process.env.SALDO_BACKUP_KEY_FILE || '.secrets/backup.key')

  if (operation === 'key') {
    // Solo genera una clave nueva, nunca reemplaza una ya existente.
    const path = resolve(file)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const key = newBackupKey()
    try {
      await writeFile(path, key, { flag: 'wx', mode: 0o600 })
      console.log('Clave creada. Guárdala separada de los respaldos; perderla impide recuperarlos.')
    } finally {
      key.fill(0)
    }
  } else {
    const database = process.env.SALDO_BACKUP_DATABASE_URL
    if (!database) throw new Error('Define SALDO_BACKUP_DATABASE_URL hacia una base local administrada')
    const url = new URL(requireLoopback('SALDO_BACKUP_DATABASE_URL', database, ['postgresql:', 'postgres:']))
    if (!/^\/saldo_local(_[a-z0-9]+)?$/.test(url.pathname)) {
      throw new Error('La base de respaldo local debe llamarse saldo_local o saldo_local_<nombre>')
    }
    const handle = await open(keyPath, constants.O_RDONLY | constants.O_NOFOLLOW)
    let key
    try {
      const info = await handle.stat()
      if (
        !info.isFile() ||
        info.size !== 32 ||
        (info.mode & 0o077) !== 0 ||
        (typeof process.getuid === 'function' && info.uid !== process.getuid())
      ) {
        throw new Error('La clave debe ser un archivo propio de 32 bytes con permisos 0600')
      }
      key = await handle.readFile()
    } finally {
      await handle.close()
    }
    const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 3000 })
    try {
      await client.connect()
      const files = (await readdir(new URL('../../db/migrations/', import.meta.url)))
        .filter((name) => name.endsWith('.sql'))
        .sort()
      const { rows } = await client.query('select name, sha256 from local.applied')
      const applied = new Map(rows.map(({ name, sha256 }) => [name, sha256]))
      for (const name of files) {
        const sql = await readFile(new URL(`../../db/migrations/${name}`, import.meta.url), 'utf8')
        if (applied.get(`migrations/${name}`) !== createHash('sha256').update(sql).digest('hex')) {
          throw new Error('La base no tiene las mismas migraciones que esta versión de Saldo')
        }
      }
      if (rows.some(({ name }) => name.startsWith('migrations/') && !files.includes(name.slice(11)))) {
        throw new Error('La base tiene migraciones posteriores o desconocidas')
      }
      const schema = files.at(-1)
      if (!schema) throw new Error('No hay migraciones')
      if (operation === 'export') {
        const encrypted = await exportEncryptedData(client, schema, key)
        await writeFile(resolve(file), encrypted, { flag: 'wx', mode: 0o600 })
        console.log('Respaldo cifrado creado. Conserva una copia y su clave por separado.')
      } else {
        const envelope = await readFile(resolve(file))
        await restoreEncryptedData(client, envelope, schema, key)
        console.log('Restauración verificada. Revisa los vínculos de identidad antes de habilitar acceso.')
      }
    } finally {
      key.fill(0)
      await client.end()
    }
  }
}

main().catch((error) => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,24}$/.test(error.code) ? error.code : 'FAILED'
  console.error(`No se pudo completar la operación (${code}). Revisa archivos, permisos, clave y versión del esquema.`)
  process.exitCode = 1
})
