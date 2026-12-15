import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { exportData, restoreData, type SqlClient } from './backup'

const HEADER = Buffer.from('saldo.backup.v1\n', 'ascii')
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

/** Clave aleatoria propia, independiente de Auth y de cualquier proveedor. Nunca acompaña al respaldo. */
export const newBackupKey = (): Buffer => randomBytes(KEY_BYTES)

function requireKey(key: Uint8Array) {
  if (key.byteLength !== KEY_BYTES) throw new Error('La clave de respaldo debe tener 32 bytes aleatorios')
}

/** AES-256-GCM autentica también la versión del formato. El texto plano solo existe en memoria. */
export function encryptBackup(plaintext: string, key: Uint8Array): Buffer {
  requireKey(key)
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(HEADER)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([HEADER, nonce, cipher.getAuthTag(), ciphertext])
}

/** No devuelve nada hasta comprobar autenticidad. No interpreta SQL ni acepta cambios de algoritmo. */
export function decryptBackup(envelope: Uint8Array, key: Uint8Array): string {
  requireKey(key)
  const bytes = Buffer.from(envelope)
  const at = HEADER.length
  if (bytes.length < at + NONCE_BYTES + TAG_BYTES || !bytes.subarray(0, at).equals(HEADER)) {
    throw new Error('Formato de respaldo cifrado no reconocido')
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(at, at + NONCE_BYTES))
    decipher.setAAD(HEADER)
    decipher.setAuthTag(bytes.subarray(at + NONCE_BYTES, at + NONCE_BYTES + TAG_BYTES))
    return Buffer.concat([decipher.update(bytes.subarray(at + NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString(
      'utf8',
    )
  } catch {
    throw new Error('No se pudo autenticar el respaldo; revisa la clave y el archivo')
  }
}

export const exportEncryptedData = async (client: SqlClient, schema: string, key: Uint8Array): Promise<Buffer> =>
  encryptBackup(await exportData(client, schema), key)

/** La autenticación ocurre antes de la primera consulta SQL; restaurar sigue exigiendo una base vacía. */
export const restoreEncryptedData = async (
  client: SqlClient,
  envelope: Uint8Array,
  schema: string,
  key: Uint8Array,
): Promise<void> => restoreData(client, decryptBackup(envelope, key), schema)
