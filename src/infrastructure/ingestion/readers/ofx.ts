import type { DocumentReader, OfxElement } from '@/application/ingestion/adapters'
import { ok } from '@/contracts'
import { LIMITS } from './limits'
import { decodeText } from './text'
import { unreadable } from './unreadable'

const MAX_DEPTH = 24
const MAX_ELEMENTS = 100_000
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

type Node = { name: string; value: string; children: Node[] }

/** Solo las entidades predefinidas: una declarada por el documento no se expande. */
const decode = (text: string) =>
  text
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => ENTITIES[name] as string)
    .trim()
    .slice(0, LIMITS.text)

/**
 * Lee las dos formas de OFX. En la 1.x un dato no cierra su etiqueta y un grupo sí: si al cerrar un grupo quedan elementos
 * abiertos, eran datos vacíos y lo que parecía contener es en realidad lo que seguía.
 */
function parseOfx(text: string): OfxElement | null {
  const root: Node = { name: '', value: '', children: [] }
  const open = [root]
  let elements = 0
  for (const [, closing, rawName = '', rawValue = ''] of text.matchAll(/<(\/?)([A-Za-z0-9.]{1,40})>([^<]*)/g)) {
    const name = rawName.toUpperCase()
    const parent = open.at(-1) as Node
    if (closing !== '') {
      const at = open.findLastIndex((node) => node.name === name)
      // El cierre de un dato que ya se leyó.
      if (at <= 0) continue
      for (let i = open.length - 1; i > at; i--) {
        const empty = open[i] as Node
        ;(open[i - 1] as Node).children.push(...empty.children.splice(0))
      }
      open.length = at
      continue
    }
    if (++elements > MAX_ELEMENTS) return null
    const node: Node = { name, value: decode(rawValue), children: [] }
    parent.children.push(node)
    if (node.value === '') open.push(node)
    if (open.length > MAX_DEPTH) return null
  }
  return root.children.find(({ name }) => name === 'OFX') ?? null
}

export const ofxReader: DocumentReader = {
  format: 'ofx',
  matches: (bytes) => {
    // Se decodifica entero: cortar antes podría partir un carácter.
    const start = decodeText(bytes)?.trimStart().slice(0, 4_096) ?? ''
    return /^OFXHEADER\s*:/i.test(start) || /^(<\?xml[^>]*\?>\s*)?(<\?OFX[^>]*\?>\s*)?<OFX>/i.test(start)
  },
  read: async (bytes) => {
    const text = decodeText(bytes)
    // Una declaración de tipo permitiría definir entidades; un OFX legítimo no la trae.
    if (text === null || /<!(DOCTYPE|ENTITY)/i.test(text)) return unreadable('ofx', 'damaged')
    const root = parseOfx(text)
    return root === null ? unreadable('ofx', 'damaged') : ok({ kind: 'ofx', root })
  },
}
