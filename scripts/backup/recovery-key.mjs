import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// El secreto se introduce mediante archivo privado, nunca como argumento, variable o salida de consola.
let passphrase
try {
  const [operation, directory, passwordFile] = process.argv.slice(2)
  const repository = fileURLToPath(new URL('../../', import.meta.url)),
    target = resolve(directory ?? '.')
  if (
    !['generate', 'verify'].includes(operation) ||
    !directory ||
    !passwordFile ||
    !isAbsolute(directory) ||
    !isAbsolute(passwordFile) ||
    !relative(repository, target).startsWith('..')
  )
    throw new Error('Destino privado externo requerido')
  const file = await open(passwordFile, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size < 20 || stat.size > 4096)
      throw new Error('Archivo privado requerido')
    passphrase = await file.readFile()
  } finally {
    await file.close()
  }
  if (operation === 'generate') {
    await mkdir(target, { mode: 0o700 })
    const pair = generateKeyPairSync('rsa', {
      modulusLength: 3072,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
    })
    await writeFile(resolve(target, 'recovery.private.pem'), pair.privateKey, { mode: 0o600, flag: 'wx' })
    await writeFile(resolve(target, 'recovery.public.pem'), pair.publicKey, { mode: 0o600, flag: 'wx' })
  }
  const privateFile = await open(resolve(target, 'recovery.private.pem'), constants.O_RDONLY | constants.O_NOFOLLOW)
  let privateKey
  try {
    const stat = await privateFile.stat()
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 32000)
      throw new Error('Clave privada no válida')
    const pem = await privateFile.readFile('utf8')
    if (!pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----')) throw new Error('Clave sin cifrar')
    privateKey = createPrivateKey({ key: pem, passphrase })
  } finally {
    await privateFile.close()
  }
  const publicKey = createPublicKey(privateKey)
  const fingerprint = createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
  // La comprobación funcional del sello se realiza con el mismo módulo del runner.
  await import('../db/typescript.mjs')
  const { sealBackup, openSealedBackup } = await import('../../src/infrastructure/db/sealed-backup.ts')
  const probe = randomBytes(32).toString('hex')
  if (
    openSealedBackup(sealBackup(probe, publicKey.export({ type: 'spki', format: 'pem' }).toString()), privateKey) !==
    probe
  )
    throw new Error('Recuperación no comprobada')
  console.log(`Clave cifrada y recuperación comprobadas. Huella pública SHA-256: ${fingerprint}`)
} catch {
  console.error(
    'No fue posible preparar o verificar la clave. Revisar destino, permisos y frase privada; no se muestran secretos.',
  )
  process.exitCode = 1
} finally {
  passphrase?.fill(0)
}
