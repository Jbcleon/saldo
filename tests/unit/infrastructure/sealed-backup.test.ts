import { generateKeyPairSync } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { openSealedBackup, sealBackup } from '@/infrastructure/db/sealed-backup'

let pair: ReturnType<typeof generateKeyPairSync>
let publicPem: string
beforeAll(() => {
  pair = generateKeyPairSync('rsa', { modulusLength: 3072 })
  publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
})
describe('copia cifrada con clave pública de recuperación', () => {
  it('el runner puede sellar sin recibir la clave privada y restaura exactamente las cifras', () => {
    const plain = '{"minor":"9223372036854775807","unit":"CLP"}'
    const a = sealBackup(plain, publicPem),
      b = sealBackup(plain, publicPem)
    expect(a.equals(b)).toBe(false)
    expect(a.includes(Buffer.from(plain))).toBe(false)
    expect(openSealedBackup(a, pair.privateKey)).toBe(plain)
  })
  it('rechaza daños en clave envuelta, cifra o formato sin entregar texto parcial', () => {
    const a = sealBackup('datos sintéticos', publicPem)
    for (const index of [0, 30, a.length - 1]) {
      const altered = Buffer.from(a)
      altered[index] = (altered[index] ?? 0) ^ 1
      expect(() => openSealedBackup(altered, pair.privateKey)).toThrow()
    }
    expect(() => openSealedBackup(a.subarray(0, 25), pair.privateKey)).toThrow()
    expect(() => openSealedBackup(a, pair.publicKey)).toThrow()
  })
  it('no acepta un algoritmo o tamaño de clave insuficiente', () => {
    const weak = generateKeyPairSync('rsa', { modulusLength: 1024 })
      .publicKey.export({ type: 'spki', format: 'pem' })
      .toString()
    expect(() => sealBackup('prueba', weak)).toThrow('3072')
  })
})
