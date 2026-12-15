import { describe, expect, it, vi } from 'vitest'
import { decryptBackup, encryptBackup, newBackupKey, restoreEncryptedData } from '@/infrastructure/db/encrypted-backup'

const plaintext = '{"minor":"9223372036854775807","name":"Cuenta sintética Ñ"}\n'

describe('respaldo cifrado autenticado', () => {
  it('recupera exactamente texto, importes y Unicode sin exponerlos en el archivo', () => {
    const key = newBackupKey()
    const encrypted = encryptBackup(plaintext, key)
    expect(decryptBackup(encrypted, key)).toBe(plaintext)
    expect(encrypted.includes(Buffer.from('9223372036854775807'))).toBe(false)
    expect(encrypted.includes(Buffer.from('Cuenta sintética'))).toBe(false)
  })

  it('dos respaldos del mismo contenido usan nonces diferentes', () => {
    const key = newBackupKey()
    expect(encryptBackup(plaintext, key)).not.toEqual(encryptBackup(plaintext, key))
  })

  it('rechaza otra clave, truncamiento y alteración de cualquier parte', () => {
    const key = newBackupKey()
    const encrypted = encryptBackup(plaintext, key)
    expect(() => decryptBackup(encrypted, newBackupKey())).toThrow('autenticar')
    for (const at of [0, 15, 20, 30, encrypted.length - 1]) {
      const changed = Buffer.from(encrypted)
      changed[at] = (changed[at] ?? 0) ^ 1
      expect(() => decryptBackup(changed, key)).toThrow()
    }
    expect(() => decryptBackup(encrypted.subarray(0, 10), key)).toThrow('Formato')
    expect(() => decryptBackup(encrypted.subarray(0, -1), key)).toThrow('autenticar')
  })

  it('no permite claves de otra longitud', () => {
    for (const size of [0, 16, 31, 33]) {
      expect(() => encryptBackup(plaintext, new Uint8Array(size))).toThrow('32 bytes')
    }
  })

  it('un respaldo no autenticado se rechaza antes de consultar o escribir la base', async () => {
    const query = vi.fn()
    await expect(
      restoreEncryptedData({ query }, encryptBackup(plaintext, newBackupKey()), 'v1', newBackupKey()),
    ).rejects.toThrow('autenticar')
    expect(query).not.toHaveBeenCalled()
  })
})
