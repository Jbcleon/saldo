// Materializa un stack nuevo; no modifica las migraciones fuente ni conecta a un proveedor.
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import './typescript.mjs'

const { supabaseMigration, SUPABASE_PERMISSIONS, SUPABASE_IDENTITY_UPGRADE, SUPABASE_ACCESS_GUARD } = await import(
  '../../src/infrastructure/supabase/migrations.ts'
)
const output = process.argv[2]
if (!output) throw new Error('Indica un directorio nuevo para el stack Supabase')
await mkdir(resolve(output), { recursive: true })
const root = new URL('../../db/migrations/', import.meta.url)
const files = (await readdir(root)).filter((name) => name.endsWith('.sql')).sort()
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const manifest = []
for (const name of files) {
  const source = await readFile(new URL(name, root), 'utf8')
  const sql = supabaseMigration(name, source)
  await writeFile(resolve(output, name), sql, { flag: 'wx' })
  manifest.push({ name, sourceSha256: sha256(source), appliedSha256: sha256(sql) })
}
// El orden del manifiesto es el de aplicación: el upgrade inicial nunca puede reemplazar el guard final.
for (const [name, sql] of [
  ['platform-identity-upgrade.sql', SUPABASE_IDENTITY_UPGRADE],
  ['platform-access-guard.sql', SUPABASE_ACCESS_GUARD],
  ['platform-permissions.sql', SUPABASE_PERMISSIONS],
]) {
  await writeFile(resolve(output, name), sql, { flag: 'wx' })
  manifest.push({ name, sourceSha256: sha256(sql), appliedSha256: sha256(sql) })
}
await writeFile(resolve(output, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' })
console.log('Stack materializado sin modificar migraciones fuente.')
