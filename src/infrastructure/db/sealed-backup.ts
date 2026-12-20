import { constants, createPublicKey, type KeyObject, privateDecrypt, publicEncrypt } from 'node:crypto'
import { decryptBackup, encryptBackup, newBackupKey } from './encrypted-backup'

const HEADER = Buffer.from('saldo.sealed-backup.v1\n', 'ascii')
const LENGTH_BYTES = 4

/** El proceso automático recibe solo la clave pública; la privada permanece fuera del runner y del almacenamiento. */
export function sealBackup(plaintext: string, publicPem: string): Buffer {
  const publicKey = createPublicKey(publicPem)
  if (
    publicKey.asymmetricKeyType !== 'rsa' ||
    (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072 ||
    (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) > 8192
  )
    throw new Error('La clave pública de recuperación debe ser RSA de al menos 3072 bits')
  const key = newBackupKey()
  try {
    const wrapped = publicEncrypt(
      { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      key,
    )
    const length = Buffer.alloc(LENGTH_BYTES)
    length.writeUInt32BE(wrapped.length)
    return Buffer.concat([HEADER, length, wrapped, encryptBackup(plaintext, key)])
  } finally {
    key.fill(0)
  }
}

/** Recuperación administrativa offline. Algoritmos fijos; no acepta claves, comandos ni rutas del archivo. */
export function openSealedBackup(envelope: Uint8Array, recoveryKey: KeyObject): string {
  const bytes = Buffer.from(envelope),
    offset = HEADER.length
  if (bytes.length < offset + LENGTH_BYTES || !bytes.subarray(0, offset).equals(HEADER))
    throw new Error('Formato de copia sellada no reconocido')
  const length = bytes.readUInt32BE(offset),
    start = offset + LENGTH_BYTES
  if (length < 384 || length > 1024 || bytes.length <= start + length) throw new Error('Copia sellada incompleta')
  let key: Buffer | undefined
  try {
    key = privateDecrypt(
      { key: recoveryKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      bytes.subarray(start, start + length),
    )
    return decryptBackup(bytes.subarray(start + length), key)
  } catch {
    throw new Error('No fue posible autenticar la copia con esta clave de recuperación')
  } finally {
    key?.fill(0)
  }
}
