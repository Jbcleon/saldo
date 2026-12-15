/**
 * Texto de un archivo, o `null` si no es texto. Un archivo en la codificación de Windows casi nunca es UTF-8 válido, así que
 * basta con probar UTF-8 primero.
 */
export function decodeText(bytes: Uint8Array): string | null {
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)
  const encodings = utf16 ? [bytes[0] === 0xff ? 'utf-16le' : 'utf-16be'] : ['utf-8', 'windows-1252']
  for (const encoding of encodings) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
      // Solo los espacios en blanco son caracteres de control legítimos en un texto.
      return /[^\P{Cc}\t\n\r]/u.test(text) ? null : text
    } catch {}
  }
  return null
}

export const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  signature.every((byte, index) => bytes[index] === byte)
