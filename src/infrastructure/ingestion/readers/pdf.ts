import { getDocumentProxy } from 'unpdf'
import type { DocumentReader, Fragment, TextLine } from '@/application/ingestion/adapters'
import { ok } from '@/contracts'
import { LIMITS, unreadable } from './limits'
import { startsWith } from './text'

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
export const pdfReader: DocumentReader = {
  format: 'pdf',
  matches: (bytes) => startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]),
  read: async (bytes) => {
    try {
      // La biblioteca se queda con el arreglo que recibe: se le entrega una copia.
      const document = await getDocumentProxy(new Uint8Array(bytes), { stopAtErrors: true })
      try {
        if (document.numPages > LIMITS.pages) return unreadable('pdf', 'limits')
        const pages: TextLine[][] = []
        for (let number = 1; number <= document.numPages; number++) {
          const { items } = await (await document.getPage(number)).getTextContent()
          if (items.length > LIMITS.rows * 4) return unreadable('pdf', 'limits')
          const pieces = items.flatMap((item): Piece[] => {
            if (!('str' in item) || item.str.trim() === '') return []
            const [, , , , x = 0, y = 0] = item.transform as number[]
            return [{ text: item.str, x, y, width: item.width, height: item.height || 8 }]
          })
          pages.push(linesOf(pieces))
        }
        return pages.every((lines) => lines.length === 0) ? unreadable('pdf', 'no_text') : ok({ kind: 'text', pages })
      } finally {
        await document.loadingTask.destroy()
      }
    } catch (error) {
      return unreadable('pdf', error instanceof Error && error.name === 'PasswordException' ? 'protected' : 'damaged')
    }
  },
}
