import { getDocumentProxy } from 'unpdf'
import type { Fragment, TextLine } from '@/application/ingestion/adapters'
import { LIMITS, type Reason } from '../limits.ts'

type Piece = { text: string; x: number; y: number; width: number; height: number }

/** Une los trozos de una misma línea y separa en fragmentos donde hay un espacio mayor que el de una palabra. */
function lineOf(pieces: Piece[]): TextLine {
  const fragments: { from: number; to: number; text: string }[] = []
  for (const { text, x, width, height } of pieces.sort((a, b) => a.x - b.x)) {
    const last = fragments.at(-1)
    const gap = last === undefined ? Number.POSITIVE_INFINITY : x - last.to
    if (last !== undefined && gap < height * 0.6) {
      last.text += gap > height * 0.12 && !last.text.endsWith(' ') ? ` ${text}` : text
      last.to = x + width
    } else fragments.push({ from: x, to: x + width, text })
  }
  return fragments.flatMap(({ from, to, text }): Fragment[] => {
    const trimmed = text.replace(/\s+/g, ' ').trim().slice(0, LIMITS.text)
    return trimmed === '' ? [] : [{ from, to, text: trimmed }]
  })
}

function linesOf(pieces: Piece[]): TextLine[] {
  const lines: Piece[][] = []
  for (const piece of pieces.sort((a, b) => b.y - a.y)) {
    const first = lines.at(-1)?.[0]
    if (first !== undefined && Math.abs(first.y - piece.y) <= Math.max(first.height, piece.height) / 3) {
      lines.at(-1)?.push(piece)
    } else lines.push([piece])
  }
  return lines.map(lineOf).filter((line) => line.length > 0)
}

/** Solo el texto que trae el PDF. Uno escaneado no se lee: reconocer caracteres puede inventar una cifra. */
export async function readPdf(
  bytes: Uint8Array,
  password?: string,
): Promise<{ kind: 'text'; pages: TextLine[][] } | Reason> {
  if (password !== undefined && (typeof password !== 'string' || password.length < 1 || password.length > 256))
    return 'protected'
  let document: Awaited<ReturnType<typeof getDocumentProxy>> | undefined
  try {
    document = await getDocumentProxy(bytes, { stopAtErrors: true, verbosity: 0, password })
    if (document.numPages > LIMITS.pages) return 'limits'
    const pages: TextLine[][] = []
    let fragments = 0
    for (let number = 1; number <= document.numPages; number++) {
      const pieces: Piece[] = []
      const reader = (await document.getPage(number)).streamTextContent().getReader()
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const { items } = next.value
        fragments += items.length
        if (fragments > LIMITS.fragments) return 'limits'
        for (const item of items) {
          if (!('str' in item) || item.str.trim() === '') continue
          const [, , , , x = 0, y = 0] = item.transform as number[]
          pieces.push({ text: item.str, x, y, width: item.width, height: item.height || 8 })
        }
      }
      pages.push(linesOf(pieces))
    }
    return pages.every((lines) => lines.length === 0) ? 'no_text' : { kind: 'text', pages }
  } catch (error) {
    return error instanceof Error && error.name === 'PasswordException' ? 'protected' : 'damaged'
  } finally {
    await document?.loadingTask.destroy().catch(() => {})
  }
}
