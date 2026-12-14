import { inflateRawSync } from 'node:zlib'

const CENTRAL = 0x02014b50
const END = 0x06054b50

/**
 * Nombres de un ZIP, o `null` si al abrirlo excedería `limit` bytes o su índice no dice la verdad. Se descomprime cada
 * entrada con un tope antes de entregar el archivo a una biblioteca, que confiaría en el tamaño declarado.
 */
export function inspectZip(bytes: Uint8Array, limit: number): string[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  const lowest = Math.max(0, end - 65_535)
  while (end >= lowest && view.getUint32(end, true) !== END) end--
  if (end < lowest) return null
  const count = view.getUint16(end + 10, true)
  const names: string[] = []
  let at = view.getUint32(end + 16, true)
  let budget = limit
  try {
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== CENTRAL) return null
      const [method, packed, size] = [
        view.getUint16(at + 10, true),
        view.getUint32(at + 20, true),
        view.getUint32(at + 24, true),
      ]
      const [name, extra, comment] = [28, 30, 32].map((offset) => view.getUint16(at + offset, true)) as [
        number,
        number,
        number,
      ]
      const local = view.getUint32(at + 42, true)
      names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name)))
      const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const content = bytes.subarray(data, data + packed)
      if (size > budget) return null
      // `maxOutputLength` no admite cero, y una entrada vacía no pesa nada.
      const actual =
        method === 0
          ? content.length
          : method === 8
            ? inflateRawSync(content, { maxOutputLength: size + 1 }).length
            : -1
      if (actual !== size) return null
      budget -= size
      at += 46 + name + extra + comment
    }
  } catch {
    return null
  }
  return names
}
