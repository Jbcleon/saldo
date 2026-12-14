import { crc32, inflateRawSync } from 'node:zlib'

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50

export type Entry = { readonly name: string; readonly content: Uint8Array }

/**
 * Las entradas que acepta `wanted`, ya descomprimidas, o `null` si juntas exceden `limit` bytes o el índice no dice la verdad.
 * Las demás ni se abren.
 */
export function extract(bytes: Uint8Array, wanted: (name: string) => boolean, limit: number): Entry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  const lowest = Math.max(0, end - 65_535)
  while (end >= lowest && view.getUint32(end, true) !== END) end--
  if (end < lowest) return null
  const entries = new Map<string, Entry>()
  let budget = limit
  try {
    const count = view.getUint16(end + 10, true)
    let at = view.getUint32(end + 16, true)
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== CENTRAL) return null
      const method = view.getUint16(at + 10, true)
      const packed = view.getUint32(at + 20, true)
      const size = view.getUint32(at + 24, true)
      const local = view.getUint32(at + 42, true)
      const nameLength = view.getUint16(at + 28, true)
      const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
      if (!wanted(name)) continue
      const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const raw = bytes.subarray(data, data + packed)
      // Los nombres se comparan sin distinguir mayúsculas: dos iguales tendrían dos lecturas.
      if (size > budget || entries.has(name.toLowerCase()) || (method !== 0 && method !== 8)) return null
      const content = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: size + 1 })
      if (content.length !== size) return null
      budget -= size
      entries.set(name.toLowerCase(), { name, content })
    }
  } catch {
    return null
  }
  return [...entries.values()]
}

/** Un ZIP nuevo, sin comprimir, que contiene solo esas entradas. */
export function pack(entries: readonly Entry[]): Uint8Array {
  const parts: Uint8Array[] = []
  const index: Uint8Array[] = []
  let offset = 0
  for (const { name, content } of entries) {
    const label = new TextEncoder().encode(name)
    const header = (signature: number, length: number, shift: number) => {
      const view = new DataView(new ArrayBuffer(length))
      view.setUint32(0, signature, true)
      view.setUint32(shift + 14, crc32(content), true)
      view.setUint32(shift + 18, content.length, true)
      view.setUint32(shift + 22, content.length, true)
      view.setUint16(shift + 26, label.length, true)
      return view
    }
    const central = header(CENTRAL, 46, 2)
    central.setUint32(42, offset, true)
    parts.push(new Uint8Array(header(LOCAL, 30, 0).buffer), label, content)
    index.push(new Uint8Array(central.buffer), label)
    offset += 30 + label.length + content.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, END, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(
    12,
    index.reduce((sum, part) => sum + part.length, 0),
    true,
  )
  end.setUint32(16, offset, true)
  return new Uint8Array(Buffer.concat([...parts, ...index, new Uint8Array(end.buffer)]))
}
