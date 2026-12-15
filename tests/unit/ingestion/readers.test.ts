import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { deflateRawSync, deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import type { DocumentContent, OfxElement } from '@/application/ingestion/adapters'
import { READERS } from '@/infrastructure/ingestion/readers'
import { readIsolated } from '@/infrastructure/ingestion/readers/isolated'
import { readPdf } from '@/infrastructure/ingestion/readers/isolated/pdf'
import { extract, pack } from '@/infrastructure/ingestion/readers/isolated/zip'
import { LIMITS } from '@/infrastructure/ingestion/readers/limits'
import { csv, pdf, workbook } from '../../../scripts/ingestion/documents'
import { expectOk } from '../domain/support'

// Cada documento se lee en un hilo nuevo, que tarda en partir si el equipo está ocupado.
vi.setConfig({ testTimeout: 30_000 })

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

type Part = { name: string; content: Uint8Array; size?: number; method?: 0 | 8; localMethod?: 0 | 8 }
const join = (parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))

/** Un ZIP en el que el índice y las cabeceras pueden mentir. */
function zip(parts: Part[]): Uint8Array {
  const files: Uint8Array[] = []
  const index: Uint8Array[] = []
  let offset = 0
  for (const { name, content, method = 8, localMethod = method, size = content.length } of parts) {
    const raw = method === 8 ? new Uint8Array(deflateRawSync(content)) : content
    const label = encode(name)
    const local = new DataView(new ArrayBuffer(30))
    const central = new DataView(new ArrayBuffer(46))
    local.setUint32(0, 0x04034b50, true)
    central.setUint32(0, 0x02014b50, true)
    for (const [view, at, value] of [
      [local, 8, localMethod],
      [central, 10, method],
    ] as const) {
      view.setUint16(at, value, true)
      view.setUint32(at + 10, raw.length, true)
      view.setUint32(at + 14, size, true)
      view.setUint16(at + 18, label.length, true)
    }
    central.setUint32(42, offset, true)
    files.push(new Uint8Array(local.buffer), label, raw)
    index.push(new Uint8Array(central.buffer), label)
    offset += 30 + label.length + raw.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(10, parts.length, true)
  end.setUint32(16, offset, true)
  return join([...files, ...index, new Uint8Array(end.buffer)])
}

const OFFICE = 'http://schemas.openxmlformats.org'
const BOOK: Part[] = Object.entries({
  '[Content_Types].xml': `<Types xmlns="${OFFICE}/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  'xl/workbook.xml': `<workbook xmlns="${OFFICE}/spreadsheetml/2006/main" xmlns:r="${OFFICE}/officeDocument/2006/relationships"><sheets><sheet name="a" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${OFFICE}/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  'xl/worksheets/sheet1.xml': `<worksheet xmlns="${OFFICE}/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
}).map(([name, text]) => ({ name, content: encode(`<?xml version="1.0"?>${text}`) }))

/** Una planilla OpenDocument que en pocos bytes declara diecisiete mil millones de celdas. */
const ODS = `<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet><table:table table:name="a"><table:table-row table:number-rows-repeated="1048576"><table:table-cell office:value-type="float" office:value="7" table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`

describe('reconocer un archivo', () => {
  it('por su contenido, nunca por su nombre', () => {
    const formatOf = (bytes: Uint8Array) => READERS.find((reader) => reader.matches(bytes))?.format
    expect(formatOf(workbook({ Hoja: [['a']] }, 'xls'))).toBe('xls')
    expect(formatOf(workbook({ Hoja: [['a']] }, 'xlsx'))).toBe('xlsx')
    expect(formatOf(pdf([[{ x: 10, y: 10, text: 'a' }]]))).toBe('pdf')
    expect(formatOf(encode('OFXHEADER:100\n<OFX></OFX>'))).toBe('ofx')
    // Una tilde justo donde se mira el comienzo no impide reconocerlo.
    expect(formatOf(encode(`<OFX><ORG>CRÍTICA</ORG><X>${'a'.repeat(4_064)}ÑÑÑ</X></OFX>`))).toBe('ofx')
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
    const content = new Uint8Array(2_000_000)
    for (const size of [100, LIMITS.inflated + 1, 2_000_001]) {
      expect((await read(zip([{ name: 'xl/workbook.xml', content, size }]))).result).toMatchObject({
        error: { code: 'document_unreadable', detail: 'xlsx:limits' },
      })
    }
  })

  describe('un ZIP ambiguo se lee de una sola manera', () => {
    const book = (extra: Part[] = []) => zip([...BOOK, ...extra])
    const bomb = { name: 'xl/media/x.xml', content: new Uint8Array(LIMITS.inflated + 1) }
    const seven = [[['7']]]

    it('a la biblioteca solo llegan las partes inspeccionadas', async () => {
      const ignored = [
        { name: 'Index.zip', content: book() },
        { name: 'content.xml', content: encode(ODS) },
        { name: 'x', content: bomb.content },
      ]
      expect(await tableOf(book(ignored))).toEqual(seven)
      const wanted = (name: string) => name.startsWith('xl/')
      const names = extract(pack(extract(book(ignored), wanted, 10_000) ?? []), () => true, 10_000)
      expect(names?.map(({ name }) => name)).toEqual(BOOK.map(({ name }) => name).filter(wanted))
    })

    it('un segundo índice al final no agrega lo que el primero no declara', async () => {
      const bad = book([bomb])
      const good = book()
      const start = bad.length - 22
      const end = new DataView(good.buffer, good.length - 22)
      // El índice bueno queda corrido; el malo termina en los últimos veinte bytes, donde no cabe un cierre completo.
      const directory = end.getUint32(16, true)
      let at = directory
      for (let i = 0; i < end.getUint16(10, true); i++) {
        const entry = new DataView(good.buffer, at)
        entry.setUint32(42, entry.getUint32(42, true) + start, true)
        at += 46 + entry.getUint16(28, true)
      }
      end.setUint32(16, directory + start, true)
      end.setUint16(20, 20, true)
      expect(await tableOf(join([bad.slice(0, start), good, bad.slice(start, -2)]))).toEqual(seven)
    })

    it('si la cabecera local contradice al índice, vale el índice', async () => {
      const packed = new Uint8Array(deflateRawSync(bomb.content))
      expect(await tableOf(book([{ name: bomb.name, content: packed, method: 0, localMethod: 8 }]))).toEqual(seven)
      expect((await read(book([bomb]))).result).toMatchObject({ error: { detail: 'xlsx:limits' } })
    })

    it('sin las partes de un libro de Excel no se abre, aunque contenga otro formato u otro archivo', async () => {
      const workbookPart = BOOK.filter(({ name }) => name === 'xl/workbook.xml')
      for (const extra of [
        { name: 'content.xml', content: encode(ODS) },
        { name: 'Index.zip', content: book([bomb]) },
      ]) {
        expect((await read(zip([...workbookPart, extra]))).result).toMatchObject({ error: { detail: 'xlsx:damaged' } })
      }
      expect((await read(zip([...BOOK, ...BOOK]))).result.ok).toBe(false)
    })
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

describe('un archivo que pide demasiado trabajo', () => {
  /** Formularios anidados: cada uno llama diez veces al siguiente. Menos de 3 KB que equivalen a mil millones de textos. */
  const nested = () => {
    const levels = 10
    const form = (content: string, resources: string) =>
      `<< /Type /XObject /Subtype /Form /BBox [0 0 600 840] /Resources << /Font << /F1 3 0 R >> ${resources} >> /Length ${content.length} >>\nstream\n${content}\nendstream`
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 840] /Resources << /XObject << /X 6 0 R >> >> /Contents 5 0 R >>',
      '<< /Length 5 >>\nstream\n/X Do\nendstream',
      ...Array.from({ length: levels }, (_, i) =>
        i === levels - 1
          ? form('BT /F1 8 Tf 1 0 0 1 50 700 Tm (a) Tj ET', '')
          : form('/X Do '.repeat(10), `/XObject << /X ${i + 7} 0 R >>`),
      ),
    ]
    const body = objects.map((object, index) => `${index + 1} 0 obj\n${object}\nendobj\n`).join('')
    return encode(`%PDF-1.5\n${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF`)
  }
  /** Un PDF de una página con ese contenido, comprimido. */
  const page = (content: string) => {
    const packed = deflateSync(content)
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 840] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
      `<< /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`,
    ].map((object, index) => `${index + 1} 0 obj\n${object}${index === 4 ? '' : '\nendobj\n'}`)
    return join([
      ...[encode(`%PDF-1.5\n${objects.join('')}`), packed],
      encode('\nendstream\nendobj\ntrailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF'),
    ])
  }
  const budget = { milliseconds: 15_000, heapMb: 256, externalBytes: 256 * 1024 * 1024, checkEvery: 20 }

  it('se corta sin detener el resto de la aplicación', async () => {
    let ticks = 0
    const timer = setInterval(() => ticks++, 10)
    const result = await readIsolated('pdf', nested(), { ...budget, milliseconds: 1_000 })
    clearInterval(timer)
    expect(result).toMatchObject({ error: { detail: 'pdf:limits' } })
    expect(ticks).toBeGreaterThan(5)
  })

  it('cada tope corta por sí solo: cantidad de textos, tiempo y memoria', async () => {
    const text = 'BT /F1 8 Tf 1 0 0 1 50 700 Tm (a) Tj ET\n'
    expect(await readPdf(page(text))).toMatchObject({ kind: 'text' })
    expect(await readPdf(page(text.repeat(LIMITS.fragments + 1)))).toBe('limits')
    const slow = page('q Q '.repeat(200_000))
    expect(await readIsolated('pdf', slow, budget)).toMatchObject({ error: { detail: 'pdf:no_text' } })
    for (const tight of [{ milliseconds: 1 }, { heapMb: 8 }, { externalBytes: 1, checkEvery: 1 }]) {
      expect(await readIsolated('pdf', slow, { ...budget, ...tight })).toMatchObject({
        error: { code: 'document_unreadable', detail: 'pdf:limits' },
      })
    }
  })

  it('lo que la biblioteca no entiende no llega a la consola', async () => {
    // Con un aviso por operador, la memoria se agotaría dentro de la consola y se cerraría el proceso, no solo el hilo.
    const url = new URL('../../../src/infrastructure/ingestion/readers/isolated/worker.ts', import.meta.url)
    const workerData = { format: 'pdf', bytes: page('zzz '.repeat(1_000)) }
    const worker = new Worker(url, { workerData, execArgv: [], stdout: true, stderr: true })
    const written: string[] = []
    for (const stream of [worker.stdout, worker.stderr]) stream.on('data', (chunk) => written.push(String(chunk)))
    const answer = once(worker, 'message')
    await once(worker, 'exit')
    expect(await answer).toEqual(['no_text'])
    expect(written.join('')).not.toContain('zzz')
  })
})

it('el generador de CSV y el lector se entienden', async () => {
  expect(await tableOf(csv([['a"b', 'c;d', 1, null]]))).toEqual([[['a"b', 'c;d', '1', null]]])
})
