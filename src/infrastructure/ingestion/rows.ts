import type { Cell, DocumentContent, TextLine } from '@/application/ingestion/adapters'
import {
  type ImportNotice,
  type SourceMovement,
  SourceMovementSchema,
  type SourceStatement,
  SourceStatementSchema,
  type UnitCode,
} from '@/contracts'
import { foldText, toLabel } from '@/domain/ingestion/text'
import { toMoney } from './values'

/*
 * Herramientas para escribir adaptadores. Ninguna conoce una institución.
 */

/** Una fila con su lugar en el documento. */
export type Row = { readonly cells: readonly Cell[]; readonly locator: string }

/** Encabezados que se buscan, por nombre. Cada patrón se prueba sobre el texto sin tildes ni mayúsculas. */
export type Headings<K extends string> = Readonly<Record<K, RegExp>>
export type Columns<K extends string> = Readonly<Record<K, number>>

export const textOf = (cell: Cell | undefined) => (cell?.kind === 'text' ? cell.value : '')

/** En qué posición está cada encabezado, o `null` si falta alguno: así se reconoce la fila de títulos de una tabla. */
export function findColumns<K extends string>(texts: readonly string[], headings: Headings<K>): Columns<K> | null {
  const folded = texts.map(foldText)
  const found = Object.entries<RegExp>(headings).map(([name, pattern]) => [
    name,
    folded.findIndex((text) => pattern.test(text)),
  ])
  return found.every(([, index]) => index !== -1) ? (Object.fromEntries(found) as Columns<K>) : null
}

/** Reparte los fragmentos de una línea de PDF entre columnas: cada uno va a la que mejor calza por algún borde. */
function alignTo(header: TextLine, line: TextLine): Cell[] {
  const cells: string[] = header.map(() => '')
  for (const { from, to, text } of line) {
    const distances = header.map((column) =>
      Math.min(
        Math.abs(column.from - from),
        Math.abs(column.to - to),
        Math.abs(column.from + column.to - from - to) / 2,
      ),
    )
    const index = distances.indexOf(Math.min(...distances))
    cells[index] = `${cells[index]} ${text}`.trim()
  }
  return cells.map((value) => (value === '' ? null : { kind: 'text', value }))
}

/**
 * Filas de una tabla o de un PDF, en el mismo formato. En un PDF las columnas salen de la última fila de títulos: antes de
 * encontrarla, cada fragmento es una celda.
 */
export function rowsOf<K extends string>(content: DocumentContent, headings: Headings<K>): Row[] {
  if (content.kind === 'ofx') return []
  if (content.kind === 'table') {
    return content.sheets.flatMap(({ rows }, sheet) =>
      rows.map((cells, index) => ({ cells, locator: `Hoja ${sheet + 1}, fila ${index + 1}` })),
    )
  }
  let header: TextLine | null = null
  return content.pages.flatMap((lines, page) =>
    lines.map((line, index): Row => {
      const isHeader =
        findColumns(
          line.map(({ text }) => text),
          headings,
        ) !== null
      if (isHeader) header = line
      return {
        cells:
          header === null || isHeader ? line.map(({ text }) => ({ kind: 'text', value: text })) : alignTo(header, line),
        locator: `Página ${page + 1}, línea ${index + 1}`,
      }
    }),
  )
}

/** Si alguna celda o fragmento contiene el texto. Solo para reconocer de quién es un documento. */
export function mentions(content: DocumentContent, pattern: RegExp): boolean {
  if (content.kind === 'ofx') return false
  return content.kind === 'table'
    ? content.sheets.some(({ rows }) => rows.some((row) => row.some((cell) => pattern.test(foldText(textOf(cell))))))
    : content.pages.some((lines) => lines.some((line) => line.some(({ text }) => pattern.test(foldText(text)))))
}

/** El valor que sigue a una etiqueta: en la misma celda después de dos puntos, en la siguiente o en la de abajo. */
export function valuesAfter(rows: readonly Row[], label: RegExp): Cell[] {
  return rows.flatMap(({ cells }, r) =>
    cells.flatMap((cell, c) => {
      const text = textOf(cell)
      if (!label.test(foldText(text))) return []
      const inline = text.split(':').slice(1).join(':').trim()
      const below = rows[r + 1]?.cells[c] ?? null
      const right = cells.slice(c + 1).find((next) => next !== null) ?? null
      return [inline === '' ? null : ({ kind: 'text', value: inline } as const), right, below].filter(
        (value) => value !== null,
      )
    }),
  )
}

/** Los últimos cuatro dígitos de una cuenta o de una tarjeta, o `null` si no trae. El número completo no sale de aquí. */
export function lastDigits(text: string): string | null {
  const digits = text.replace(/\D/g, '')
  return digits === '' ? null : digits.slice(-4).padStart(4, '*')
}

type MovementInput = Pick<SourceMovement, 'occurredOn' | 'nature' | 'locator'> & {
  readonly unit: UnitCode
  /** Con signo respecto de la cuenta: negativo si sale dinero o aumenta la deuda. */
  readonly minor: bigint
  readonly description: string
} & Partial<Pick<SourceMovement, 'externalId' | 'postedOn' | 'original' | 'installment'>>

/** Arma un movimiento, o `null` si algo no cumple el contrato: un adaptador no puede entregar uno a medias. */
export function movementOf({ unit, minor, description, occurredOn, ...rest }: MovementInput): SourceMovement | null {
  const parsed = SourceMovementSchema.safeParse({
    ...{ externalId: null, postedOn: occurredOn, original: null, installment: null, occurredOn },
    ...rest,
    direction: minor < 0n ? 'out' : 'in',
    amount: toMoney(unit, minor < 0n ? -minor : minor),
    description: toLabel(description),
  })
  return parsed.success ? parsed.data : null
}

/** Arma un estado de cuenta, o `null` si falta algo o no es coherente. Un total negativo es un saldo a favor: no se factura. */
export function statementOf(
  unit: UnitCode,
  { total, minimum, ...dates }: { total: bigint | null; minimum: bigint | null; closingOn: unknown; dueOn: unknown },
): SourceStatement | null {
  const parsed = SourceStatementSchema.safeParse({
    ...dates,
    total: total === null ? null : toMoney(unit, total),
    minimum: minimum === null ? null : toMoney(unit, minimum),
  })
  return parsed.success ? parsed.data : null
}

export const unreadableRow = (locator: string): ImportNotice => ({ code: 'row_unreadable', locator })
