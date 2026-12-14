import { utils, write } from '@e965/xlsx'
import type { CalendarDate } from '@/contracts'

/*
 * Documentos ficticios para las pruebas y el recorrido local. Se generan aquí porque el repositorio no admite archivos
 * bancarios, ni siquiera inventados. Siguen las estructuras públicas que cita cada adaptador: ninguno es una copia de un
 * documento real ni demuestra que el banco use ese formato.
 */

export type Grid = (string | number | null)[][]

export const workbook = (sheets: Record<string, Grid>, format: 'xls' | 'xlsx'): Uint8Array => {
  const book = utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) utils.book_append_sheet(book, utils.aoa_to_sheet(rows), name)
  return new Uint8Array(write(book, { type: 'array', bookType: format === 'xls' ? 'biff8' : 'xlsx' }))
}

export const csv = (rows: Grid, delimiter = ';'): Uint8Array =>
  new TextEncoder().encode(
    rows
      .map((row) =>
        row
          .map((cell) => (/["\n;,]/.test(`${cell}`) ? `"${`${cell}`.replace(/"/g, '""')}"` : (cell ?? '')))
          .join(delimiter),
      )
      .join('\r\n'),
  )

/** Un texto en una posición, en puntos desde la esquina superior izquierda. */
export type Placed = { x: number; y: number; text: string; size?: number }

/** Un PDF mínimo con texto, sin comprimir. */
export function pdf(pages: readonly (readonly Placed[])[]): Uint8Array {
  const objects: string[] = []
  const add = (body: string) => objects.push(body)
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`)
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  for (const [index, texts] of pages.entries()) {
    const stream = texts
      .map(({ x, y, text, size = 8 }) => {
        const escaped = text.replace(/[\\()]/g, (char) => `\\${char}`)
        return `BT /F1 ${size} Tf 1 0 0 1 ${x} ${800 - y} Tm (${escaped}) Tj ET`
      })
      .join('\n')
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 840] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
    )
    add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const at = body.length
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
    return at
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  body += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  // Una posición del índice cuenta bytes: cada carácter tiene que ocupar uno.
  return Uint8Array.from(body, (char) => char.charCodeAt(0) & 0xff)
}

const [YEAR, MONTH, DAY] = [0, 5, 8]
const full = (date: CalendarDate) => `${date.slice(DAY)}/${date.slice(MONTH, 7)}/${date.slice(YEAR, 4)}`
const short = (date: CalendarDate) => full(date).slice(0, 5)
const thousands = (amount: number) => String(Math.abs(amount)).replace(/\B(?=(\d{3})+$)/g, '.')
const pesos = (amount: number) => `${amount < 0 ? '-' : ''}$${thousands(amount)}`

/** `amount` es negativo si sale dinero. */
export type AccountMovement = { on: CalendarDate; description: string; amount: number }
export type AccountStatement = {
  issuedOn: CalendarDate
  /** Solo dígitos inventados. */
  account: string
  opening: number
  movements: readonly AccountMovement[]
}

const closingOf = ({ opening, movements }: AccountStatement) => movements.reduce((sum, m) => sum + m.amount, opening)

/** Cartola de cuenta: bloques, tabla con fechas sin año y saldo solo en algunas filas. */
export function accountRows(statement: AccountStatement): Grid {
  const { issuedOn, account, opening, movements } = statement
  const first = movements[0]?.on ?? issuedOn
  return [
    ['Banco de Chile'],
    ['Documento ficticio, sin valor'],
    ['Fecha de Emisión', full(issuedOn)],
    ['Cuenta Corriente N°', account],
    [],
    ['Saldo Inicial', 'Saldo Disponible', 'Línea de Crédito'],
    [opening, closingOf(statement), 0],
    [],
    ['Fecha', 'Descripción', 'Canal o Sucursal', 'Cargos (PESOS)', 'Abonos (PESOS)', 'Saldo (PESOS)'],
    [short(first), 'SALDO INICIAL', null, null, null, opening],
    ...movements.map(({ on, description, amount }) => [
      ...[short(on), description, 'INTERNET'],
      ...(amount < 0 ? [-amount, null] : [null, amount]),
      null,
    ]),
    [short(issuedOn), 'SALDO FINAL', null, null, null, closingOf(statement)],
    [],
    ['Infórmese sobre la garantía estatal de los depósitos.'],
  ]
}

export function accountPdf(statement: AccountStatement): Uint8Array {
  const { issuedOn, account, opening, movements } = statement
  const X = [30, 80, 330, 410, 500]
  const row = (y: number, cells: string[]): Placed[] =>
    cells.flatMap((text, i) => (text === '' ? [] : [{ x: X[i] as number, y, text }]))
  const table = [
    ['Fecha', 'Descripción', 'Cargos', 'Abonos', 'Saldo'],
    [short(movements[0]?.on ?? issuedOn), 'SALDO INICIAL', '', '', thousands(opening)],
    ...movements.map(({ on, description, amount }) => [
      ...[short(on), description],
      ...(amount < 0 ? [thousands(amount), ''] : ['', thousands(amount)]),
      '',
    ]),
    [short(issuedOn), 'SALDO FINAL', '', '', thousands(closingOf(statement))],
  ]
  return pdf([
    [
      { x: 30, y: 40, text: 'Banco de Chile', size: 14 },
      { x: 30, y: 60, text: 'Documento ficticio, sin valor' },
      ...[
        { x: 30, y: 80, text: 'Fecha de Emisión' },
        { x: 140, y: 80, text: full(issuedOn) },
        { x: 30, y: 95, text: 'Cuenta Corriente N°' },
        { x: 140, y: 95, text: account },
      ],
      ...table.flatMap((cells, i) => row(130 + i * 14, cells)),
    ],
  ])
}

export type CardCharge = {
  on: CalendarDate
  description: string
  /** Lo que se cobra este mes. Negativo si es un pago o un abono. */
  amount: number
  installment?: { number: number; count: number; price: number; total?: number }
}
export type CardStatement = {
  closingOn: CalendarDate
  dueOn: CalendarDate
  /** Los últimos cuatro dígitos. */
  card: string
  pending: number
  minimum: number
  charges: readonly CardCharge[]
}
export type ForeignCharge = { on: CalendarDate; description: string; country: string; cents: number }

const billed = ({ pending, charges }: CardStatement) => charges.reduce((sum, { amount }) => sum + amount, pending)
const two = (value: number) => String(value).padStart(2, '0')
const quota = (installment: CardCharge['installment']) =>
  installment === undefined ? '01/01' : `${two(installment.number)}/${two(installment.count)}`

/** Movimientos facturados, nacionales e internacionales. */
export function cardRows(statement: CardStatement, foreign: readonly ForeignCharge[]): Grid {
  const { closingOn, dueOn, card, charges, minimum } = statement
  const usd = foreign.reduce((sum, { cents }) => sum + cents, 0)
  const summary = (total: string | number, least: string | number) => [
    ['Monto Facturado', total],
    ['Pago Mínimo', least],
  ]
  return [
    ['Banco de Chile'],
    ['Documento ficticio, sin valor'],
    ['Tarjeta de Crédito', `**** ${card}`],
    ['Fecha de Facturación', full(closingOn)],
    ['Pagar Hasta', full(dueOn)],
    [],
    ['Movimientos Nacionales'],
    ...summary(billed(statement), minimum),
    ['Categoría', 'Fecha', 'Descripción', 'Cuotas', 'Monto ($)'],
    ...charges.map(({ on, description, amount, installment }) => [
      ...['Total de compras', full(on), description, quota(installment), amount],
    ]),
    [],
    ['Movimientos Internacionales'],
    ...summary(usd / 100, usd / 100),
    ['Categoría', 'Fecha', 'Descripción', 'País', 'Monto Moneda Origen', 'Monto (USD)'],
    ...foreign.map(({ on, description, country, cents }) => [
      ...['Compras', full(on), description, country, cents / 100, cents / 100],
    ]),
  ]
}

/** Estado de cuenta según el modelo público del Ministerio de Economía. */
export function cardPdf(statement: CardStatement): Uint8Array {
  const { closingOn, dueOn, card, pending, minimum, charges } = statement
  const dashed = (date: CalendarDate) => full(date).replace(/\//g, '-')
  const total = billed(statement)
  const bought = charges.filter(({ amount }) => amount >= 0)
  const paid = charges.filter(({ amount }) => amount < 0)
  const sum = (items: readonly CardCharge[]) => items.reduce((all, { amount }) => all + amount, 0)
  const summary: Placed[] = [
    { x: 150, y: 40, text: 'Estado de Cuenta de Tarjeta de Crédito', size: 14 },
    { x: 30, y: 60, text: 'Banco de Chile, documento ficticio sin valor' },
    { x: 30, y: 80, text: 'Nº de Tarjeta de Crédito' },
    { x: 140, y: 80, text: `XXXX XXXX XXXX ${card}` },
    { x: 310, y: 80, text: 'TOTAL A PAGAR' },
    { x: 440, y: 80, text: 'PAGAR HASTA' },
    { x: 30, y: 95, text: 'Fecha del Estado de Cuenta' },
    { x: 140, y: 95, text: dashed(closingOn) },
    { x: 320, y: 97, text: pesos(total) },
    { x: 443, y: 97, text: dashed(dueOn).replace(/-/g, ' - ') },
    { x: 280, y: 115, text: `El Pago Mínimo es de ${pesos(minimum)}. Pagar el Mínimo NO exime del pago de intereses` },
  ]
  let y = 40
  const detail: Placed[] = [{ x: 230, y, text: 'DETALLE PERIODO ACTUAL' }]
  const title = (text: string, amount: number) => {
    y += 18
    detail.push({ x: 14, y, text }, { x: 520, y, text: pesos(amount) })
  }
  const lines = (items: readonly CardCharge[]) => {
    for (const { on, description, amount, installment } of items) {
      y += 14
      const price = installment?.price ?? amount
      const cells = [
        [13, 'Santiago'],
        [52, full(on)],
        [95, '1409 88830212'],
        [205, description],
        [355, pesos(price)],
        [415, pesos(installment?.total ?? price)],
        ...(amount < 0 ? [] : [[472, quota(installment)] as const]),
        [525, pesos(amount)],
      ] as const
      detail.push(...cells.map(([x, text]) => ({ x, y, text, size: 7 })))
    }
  }
  title('1. MONTO PENDIENTE DE PAGO DEL PERIODO ANTERIOR', pending)
  title('2. TOTAL OPERACIONES REALIZADAS CON LA TARJETA TITULAR', sum(bought))
  lines(bought)
  title('8. PAGOS Y ABONOS REALIZADOS', sum(paid))
  lines(paid)
  title('9. TOTAL A PAGAR', total)
  return pdf([summary, detail])
}

/** OFX 1.0.2, con etiquetas sin cerrar. */
export function ofx({ issuedOn, account, opening, movements }: AccountStatement): Uint8Array {
  const compact = (date: CalendarDate) => `${date.replace(/-/g, '')}120000[-4:CLT]`
  const closing = movements.reduce((sum, { amount }) => sum + amount, opening)
  const transactions = movements.map(({ on, description, amount }, index) =>
    [
      ...['<STMTTRN>', `<TRNTYPE>${amount < 0 ? 'DEBIT' : 'CREDIT'}`, `<DTPOSTED>${compact(on)}`, `<TRNAMT>${amount}`],
      ...[`<FITID>FICTICIO-${compact(on).slice(0, 8)}-${index + 1}`, `<NAME>${description.replace(/&/g, '&amp;')}`],
      '</STMTTRN>',
    ].join('\n'),
  )
  return new TextEncoder().encode(
    [
      ...['OFXHEADER:100', 'DATA:OFXSGML', 'VERSION:102', 'ENCODING:UTF-8', '', '<OFX>', '<SIGNONMSGSRSV1><SONRS>'],
      ...['<FI><ORG>Banco de Chile', '<FID>1', '</FI></SONRS></SIGNONMSGSRSV1>', '<BANKMSGSRSV1><STMTTRNRS><STMTRS>'],
      ...['<CURDEF>CLP', `<BANKACCTFROM><BANKID>1<ACCTID>${account}<ACCTTYPE>CHECKING</BANKACCTFROM>`],
      ...[
        `<BANKTRANLIST><DTSTART>${compact(movements[0]?.on ?? issuedOn)}<DTEND>${compact(issuedOn)}`,
        ...transactions,
      ],
      ...['</BANKTRANLIST>', `<LEDGERBAL><BALAMT>${closing}<DTASOF>${compact(issuedOn)}</LEDGERBAL>`],
      '</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ].join('\n'),
  )
}
