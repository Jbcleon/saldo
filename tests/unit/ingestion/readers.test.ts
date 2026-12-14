import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { DocumentContent, OfxElement } from '@/application/ingestion/adapters'
import { READERS } from '@/infrastructure/ingestion/readers'
import { LIMITS } from '@/infrastructure/ingestion/readers/limits'
import { csv, pdf, workbook } from '../../../scripts/ingestion/documents'
import { expectOk } from '../domain/support'

const encode = (text: string) => new TextEncoder().encode(text)
const read = async (bytes: Uint8Array) => {
  const reader = READERS.find((item) => item.matches(bytes))
  if (reader === undefined) throw new Error('ningún lector lo reconoce')
  return { format: reader.format, result: await reader.read(bytes) }
}
const tableOf = async (bytes: Uint8Array) => {
  const content = expectOk((await read(bytes)).result)
  if (content.kind !== 'table') throw new Error('no es una tabla')
  return content.sheets.map(({ rows }) => rows.map((row) => row.map((cell) => cell?.value ?? null)))
}

describe('reconocer un archivo', () => {
  it('por su contenido, nunca por su nombre', () => {
    const formatOf = (bytes: Uint8Array) => READERS.find((reader) => reader.matches(bytes))?.format
    expect(formatOf(workbook({ Hoja: [['a']] }, 'xls'))).toBe('xls')
    expect(formatOf(workbook({ Hoja: [['a']] }, 'xlsx'))).toBe('xlsx')
    expect(formatOf(pdf([[{ x: 10, y: 10, text: 'a' }]]))).toBe('pdf')
    expect(formatOf(encode('OFXHEADER:100\n<OFX></OFX>'))).toBe('ofx')
    expect(formatOf(encode('a;b\n1;2'))).toBe('csv')
    expect(formatOf(Uint8Array.from([0x4d, 0x5a, 0x00, 0x01]))).toBeUndefined()
    expect(formatOf(encode('texto sin separadores'))).toBeUndefined()
  })
})

describe('CSV', () => {
  it('respeta comillas, saltos de línea y el separador que usa el archivo', async () => {
    expect(await tableOf(encode('a;"b; ""c""\nd";\r\n1;2,5;3'))).toEqual([
      [
        ['a', 'b; "c"\nd', null],
        ['1', '2,5', '3'],
      ],
    ])
    expect(await tableOf(encode('a,b\n"1,5",2'))).toEqual([
      [
        ['a', 'b'],
        ['1,5', '2'],
      ],
    ])
  })

  it('lee la codificación de Windows', async () => {
    expect(await tableOf(Uint8Array.from([0x41, 0xf1, 0x6f, 0x3b, 0x31]))).toEqual([[['Año', '1']]])
  })

  it('no acepta una comilla abierta ni un archivo fuera de los límites', async () => {
    expect((await read(encode('a;"b\n1;2'))).result.ok).toBe(false)
    expect((await read(encode('a;b\n'.repeat(LIMITS.rows + 2)))).result.ok).toBe(false)
    expect((await read(encode(`${';'.repeat(LIMITS.columns + 2)}\n`))).result.ok).toBe(false)
  })
})

describe('Excel', () => {
  for (const format of ['xls', 'xlsx'] as const) {
    it(`conserva la posición, los importes exactos y las fechas civiles en ${format}`, async () => {
      const bytes = workbook({ Uno: [['Año', null, 1234567], [], [0.1 + 0.2, -19.99]], Dos: [['x']] }, format)
      expect(await tableOf(bytes)).toEqual([[['Año', null, '1234567'], [], ['0.3', '-19.99']], [['x']]])
    })
  }

  it('rechaza un XLSX que declara menos de lo que ocupa, o que ocupa demasiado', async () => {
    const entry = (content: Uint8Array, declared: number) => {
      const packed = deflateRawSync(content)
      const name = encode('xl/workbook.xml')
      const local = new DataView(new ArrayBuffer(30))
      local.setUint32(0, 0x04034b50, true)
      local.setUint16(8, 8, true)
      local.setUint16(26, name.length, true)
      const central = new DataView(new ArrayBuffer(46))
      central.setUint32(0, 0x02014b50, true)
      central.setUint16(10, 8, true)
      central.setUint32(20, packed.length, true)
      central.setUint32(24, declared, true)
      central.setUint16(28, name.length, true)
      const end = new DataView(new ArrayBuffer(22))
      end.setUint32(0, 0x06054b50, true)
      end.setUint16(10, 1, true)
      end.setUint32(16, 30 + name.length + packed.length, true)
      const parts = [local, name, packed, central, name, end]
      return new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))))
    }
    const large = new Uint8Array(2_000_000)
    for (const bytes of [entry(large, 100), entry(large, LIMITS.inflated + 1), entry(large, 2_000_001)]) {
      expect((await read(bytes)).result).toMatchObject({
        error: { code: 'document_unreadable', detail: 'xlsx:limits' },
      })
    }
  })

  it('un archivo dañado falla sin repetir su contenido', async () => {
    const bytes = workbook({ Hoja: [['secreto']] }, 'xls').slice(0, 700)
    expect((await read(bytes)).result).toEqual({
      ok: false,
      error: { code: 'document_unreadable', detail: 'xls:damaged' },
    })
  })
})

describe('OFX', () => {
  const find = (element: OfxElement, name: string): OfxElement | undefined =>
    element.name === name ? element : element.children.map((child) => find(child, name)).find(Boolean)
  const rootOf = async (text: string) => {
    const content = expectOk((await read(encode(text))).result) as Extract<DocumentContent, { kind: 'ofx' }>
    return content.root
  }

  it('lee la forma sin cierres y la de XML', async () => {
    const sgml = await rootOf('OFXHEADER:100\n\n<OFX><A><B>uno &amp; dos\n<C>3</A><D>4</OFX>')
    const xml = await rootOf(
      '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><A><B>uno &amp; dos</B><C>3</C></A><D>4</D></OFX>',
    )
    expect(sgml).toEqual(xml)
    expect(find(sgml, 'B')?.value).toBe('uno & dos')
  })

  it('un dato vacío no se traga a los que siguen', async () => {
    const root = await rootOf('<OFX><T><MEMO><AMOUNT>5</T><U>1</OFX>')
    expect(find(root, 'T')?.children.map(({ name }) => name)).toEqual(['MEMO', 'AMOUNT'])
  })

  it('no expande entidades propias', async () => {
    const bytes = encode('<?xml version="1.0"?><OFX><A>1</A></OFX><!DOCTYPE x [<!ENTITY a "b">]>')
    expect((await read(bytes)).result.ok).toBe(false)
  })
})

describe('PDF', () => {
  it('agrupa por línea y separa por columna', async () => {
    const bytes = pdf([
      [
        { x: 200, y: 40, text: '$1.500' },
        { x: 20, y: 40, text: 'Compra (ñandú)' },
        { x: 20, y: 60, text: 'Pie' },
      ],
    ])
    const content = expectOk((await read(bytes)).result) as Extract<DocumentContent, { kind: 'text' }>
    expect(content.pages.map((lines) => lines.map((line) => line.map(({ text }) => text)))).toEqual([
      [['Compra (ñandú)', '$1.500'], ['Pie']],
    ])
  })

  it('uno sin texto o dañado no se lee', async () => {
    expect((await read(pdf([[]]))).result).toMatchObject({ error: { detail: 'pdf:no_text' } })
    expect((await read(encode('%PDF-1.4\nnada'))).result).toMatchObject({ error: { detail: 'pdf:damaged' } })
  })
})

it('el generador de CSV y el lector se entienden', async () => {
  expect(await tableOf(csv([['a"b', 'c;d', 1, null]]))).toEqual([[['a"b', 'c;d', '1', null]]])
})
