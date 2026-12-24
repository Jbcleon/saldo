import { describe, expect, it, vi } from 'vitest'
import type { MailMessage } from '@/application/ingestion/adapters'
import { type InspectedDocument, inspectDocument } from '@/application/ingestion/documents'
import { readWith } from '@/application/ingestion/registry'
import { type InstitutionId, InstitutionProfileSchema, type ParsedSource, type SourceSection } from '@/contracts'
import { CATALOG, INSTITUTION_PROFILES } from '@/infrastructure/ingestion/catalog'
import { PUBLIC_BANK_NOTIFICATION_SENDERS } from '@/infrastructure/ingestion/mail/public-senders'
import {
  type AccountStatement,
  accountPdf,
  accountRows,
  type CardStatement,
  cardPdf,
  cardRows,
  csv,
  type Grid,
  ofx,
  workbook,
} from '../../../scripts/ingestion/documents'
import { expectOk } from '../domain/support'

// Cada documento se lee en un hilo nuevo, que tarda en partir si el equipo está ocupado.
vi.setConfig({ testTimeout: 30_000 })

const inspect = async (bytes: Uint8Array, institutionId: InstitutionId | null = null): Promise<InspectedDocument> =>
  expectOk(await inspectDocument({ name: 'documento', bytes, institutionId }, CATALOG))
const only = ({ sections }: ParsedSource): SourceSection => {
  const [section] = sections
  if (section === undefined || sections.length > 1) throw new Error('se esperaba una sección')
  return section
}
const summary = ({ movements }: SourceSection) =>
  movements.map(({ occurredOn, direction, amount, description, nature }) => [
    ...[occurredOn, direction === 'out' ? `-${amount.minor}` : amount.minor, description, nature],
  ])

const statement: AccountStatement = {
  ...{ issuedOn: '2026-01-05', account: '0012340099', opening: 500_000 },
  movements: [
    { on: '2025-12-28', description: 'PAGO: COMERCIO FICTICIO', amount: -24_990 },
    { on: '2025-12-30', description: 'TRASPASO A: Persona Inventada', amount: -50_000 },
    { on: '2025-12-30', description: 'TRASPASO A: Persona Inventada', amount: -50_000 },
    { on: '2026-01-02', description: 'TRASPASO DE: Otra Persona', amount: 120_000 },
    { on: '2026-01-03', description: 'GIRO CAJERO AUTOMATICO', amount: -30_000 },
    { on: '2026-01-04', description: 'PAGO TARJETA DE CREDITO', amount: -80_000 },
  ],
}
const MOVEMENTS = [
  ['2025-12-28', '-24990', 'PAGO: COMERCIO FICTICIO', 'purchase'],
  ['2025-12-30', '-50000', 'TRASPASO A: Persona Inventada', 'transfer'],
  ['2025-12-30', '-50000', 'TRASPASO A: Persona Inventada', 'transfer'],
  ['2026-01-02', '120000', 'TRASPASO DE: Otra Persona', 'transfer'],
  ['2026-01-03', '-30000', 'GIRO CAJERO AUTOMATICO', 'withdrawal'],
  ['2026-01-04', '-80000', 'PAGO TARJETA DE CREDITO', 'card_payment'],
]

describe('cartola de cuenta', () => {
  const rows = accountRows(statement)
  const sources = [
    ['banco-de-chile.cartola', workbook({ Cartola: rows }, 'xls')],
    ['banco-de-chile.cartola-convertida', workbook({ Cartola: rows }, 'xlsx')],
    ['banco-de-chile.cartola-convertida', csv(rows)],
    ['banco-de-chile.cartola-pdf', accountPdf(statement)],
  ] as const

  for (const [sourceId, bytes] of sources) {
    it(`lee los mismos hechos de ${sourceId}, con el año que corresponde`, async () => {
      const { parsed, ...source } = await inspect(bytes)
      expect(source).toMatchObject({ institutionId: 'banco-de-chile', sourceId })
      const section = only(parsed)
      expect(section.account).toEqual({ ref: '0099', unit: 'CLP', products: ['checking', 'demand'] })
      expect([section.opening?.minor, section.closing?.minor]).toEqual(['500000', '385010'])
      expect(summary(section)).toEqual(MOVEMENTS)
      expect(parsed).toMatchObject({ issuedOn: '2026-01-05', notices: [] })
    })
  }

  const edited = (edit: (rows: Grid) => void) => {
    const copy = accountRows(statement)
    edit(copy)
    return workbook({ Cartola: copy }, 'xls')
  }
  const rowOf = (copy: Grid, text: string) => copy.find((row) => row[1] === text) ?? []

  it('una fila que no se entiende se informa, y los saldos delatan lo que falta', async () => {
    const { parsed } = await inspect(edited((copy) => rowOf(copy, 'PAGO: COMERCIO FICTICIO').splice(0, 1, '35/12')))
    expect(only(parsed).movements).toHaveLength(5)
    expect(parsed.notices).toEqual([
      { code: 'row_unreadable', locator: 'Hoja 1, fila 11' },
      { code: 'balance_mismatch', locator: 'CLP' },
    ])
  })

  it('no interpreta un cargo negativo ni una fila con cargo y abono', async () => {
    for (const cells of [
      [-1_000, null],
      [1_000, 1_000],
    ]) {
      const { parsed } = await inspect(
        edited((copy) => rowOf(copy, 'GIRO CAJERO AUTOMATICO').splice(3, 2, ...(cells as [number, null]))),
      )
      expect(parsed.notices.map(({ code }) => code)).toEqual(['row_unreadable', 'balance_mismatch'])
    }
  })

  it('sin el nombre del banco solo se lee si la persona dice de qué institución es', async () => {
    const bytes = edited((copy) => copy.shift())
    const unknown = await inspectDocument({ name: 'a', bytes, institutionId: null }, CATALOG)
    expect(unknown).toMatchObject({ error: { code: 'format_unrecognized' } })
    expect((await inspect(bytes, 'banco-de-chile' as InstitutionId)).sourceId).toBe('banco-de-chile.cartola')
  })

  it('sin fecha de emisión no supone el año', async () => {
    const bytes = edited((copy) => copy.splice(2, 1))
    const result = await inspectDocument({ name: 'a', bytes, institutionId: null }, CATALOG)
    expect(result).toEqual({ ok: false, error: { code: 'format_unrecognized', detail: 'banco-de-chile.cartola' } })
  })

  it('OFX trae un identificador por movimiento y el saldo final', async () => {
    const { parsed, sourceId } = await inspect(ofx(statement))
    expect(sourceId).toBe('banco-de-chile.ofx')
    const section = only(parsed)
    expect(section).toMatchObject({
      account: { ref: '0099', unit: 'CLP' },
      closing: { minor: '385010' },
      opening: null,
    })
    expect(summary(section).map((row) => row.slice(0, 3))).toEqual(MOVEMENTS.map((row) => row.slice(0, 3)))
    expect(section.movements[0]?.externalId).toBe('FICTICIO-20251228-1')
    expect(parsed.notices).toEqual([{ code: 'totals_missing', locator: 'CLP' }])
  })
})

const card: CardStatement = {
  ...{ closingOn: '2026-01-20', dueOn: '2026-02-05', card: '4321', pending: 80_000, minimum: 9_000 },
  charges: [
    { on: '2026-01-04', description: 'Comercio Ficticio', amount: 24_990 },
    {
      ...{ on: '2025-12-10', description: 'Tienda Inventada', amount: 20_000 },
      installment: { number: 2, count: 3, price: 60_000 },
    },
    {
      ...{ on: '2026-01-08', description: 'Muebles Imaginarios', amount: 35_000 },
      installment: { number: 1, count: 3, price: 99_000, total: 105_000 },
    },
    { on: '2026-01-05', description: 'Pago cancelado', amount: -80_000 },
  ],
}
const foreign = [{ on: '2026-01-11', description: 'Servicio Ejemplo', country: 'US', cents: 1_299 }]

describe('tarjeta', () => {
  it('separa lo nacional de lo internacional, cada uno con su estado de cuenta', async () => {
    for (const bytes of [workbook({ Hoja: cardRows(card, foreign) }, 'xls'), csv(cardRows(card, foreign))]) {
      const { parsed } = await inspect(bytes)
      const [national, abroad] = parsed.sections as [SourceSection, SourceSection]
      expect(national.account).toEqual({ ref: '4321', unit: 'CLP', products: ['credit_card'] })
      expect(summary(national)).toEqual([
        ['2026-01-04', '-24990', 'Comercio Ficticio', 'purchase'],
        ['2025-12-10', '-20000', 'Tienda Inventada', 'purchase'],
        ['2026-01-08', '-35000', 'Muebles Imaginarios', 'purchase'],
        ['2026-01-05', '80000', 'Pago cancelado', 'card_payment'],
      ])
      // La planilla no dice cuánto costó la compra completa.
      expect(national.movements[1]?.installment).toEqual({ part: 'one', number: 2, count: 3, total: null })
      expect(national.statement).toMatchObject({
        ...{ closingOn: '2026-01-20', dueOn: '2026-02-05' },
        ...{ total: { minor: '79990' }, minimum: { minor: '9000' } },
      })
      expect(parsed.notices).toEqual([])
      expect(summary(abroad)).toEqual([['2026-01-11', '-1299', 'Servicio Ejemplo', 'purchase']])
      expect(abroad.statement).toMatchObject({ total: { unit: 'USD', minor: '1299' } })
      expect(parsed.notices).toEqual([])
    }
  })

  it('el estado de cuenta en PDF trae el total de las compras sin interés y cuadra', async () => {
    const { parsed, sourceId } = await inspect(cardPdf(card))
    expect(sourceId).toBe('banco-de-chile.tarjeta-pdf')
    const section = only(parsed)
    expect(summary(section)).toEqual([
      ['2026-01-04', '-24990', 'Comercio Ficticio', 'purchase'],
      ['2025-12-10', '-20000', 'Tienda Inventada', 'purchase'],
      ['2026-01-08', '-35000', 'Muebles Imaginarios', 'purchase'],
      ['2026-01-05', '80000', 'Pago cancelado', 'card_payment'],
    ])
    expect(section.movements.map(({ installment }) => installment)).toEqual([
      null,
      { part: 'one', number: 2, count: 3, total: { unit: 'CLP', scale: 0, minor: '60000' } },
      // Con interés: el precio no es la suma de las cuotas, así que se pregunta.
      { part: 'one', number: 1, count: 3, total: null },
      null,
    ])
    expect(section).toMatchObject({
      ...{ account: { ref: '4321' }, opening: { minor: '80000' }, closing: { minor: '79990' } },
      statement: { closingOn: '2026-01-20', dueOn: '2026-02-05', minimum: { minor: '9000' } },
    })
    expect(parsed.notices).toEqual([])
  })
})

describe('avisos por correo', () => {
  const SENDER = ['avisos', 'bancochile.cl'].join('@')
  const mail = (subject: string, text: string, extra: Partial<MailMessage> = {}): MailMessage => ({
    ...{ from: SENDER, authenticated: true, subject, text, receivedAt: '2026-03-10T23:30:00Z' },
    ...extra,
  })
  const read = (message: MailMessage) => {
    const reading = readWith(message, CATALOG.institutions, ({ mails }) => mails, null)
    return reading.ok ? only(reading.value.parsed) : reading.error
  }

  it.each([
    [
      'Compra realizada con tu Tarjeta',
      'Te informamos una compra por $24.990 con cargo a Tarjeta de Crédito ****4321 en COMERCIO FICTICIO el 10/03/2026 19:21.',
      ['4321', 'CLP', 'credit_card', '2026-03-10', '-24990', 'COMERCIO FICTICIO', 'purchase'],
    ],
    [
      'Compra realizada con tu Tarjeta',
      'Se realizó una compra por US$12,50 con Tarjeta de Crédito ****4321 en SERVICIO EJEMPLO el 09/03/2026 08:00.',
      ['4321', 'USD', 'credit_card', '2026-03-09', '-1250', 'SERVICIO EJEMPLO', 'purchase'],
    ],
    [
      'Cargo en Cuenta',
      'Se ha realizado un giro en Cajero por $30.000 con cargo a Cuenta ****0099 el 10/03/2026 12:00.',
      ['0099', 'CLP', 'checking', '2026-03-10', '-30000', 'Giro en cajero', 'withdrawal'],
    ],
    [
      'Transferencia a Terceros',
      'Datos del destinatario\nNombre y Apellido Persona Inventada\nBanco Ejemplo\nMonto $50.000\nFecha martes 10 de marzo de 2026 19:21',
      [null, 'CLP', 'checking', '2026-03-10', '-50000', 'Transferencia a Persona Inventada', 'transfer'],
    ],
    [
      'Abono en tu cuenta',
      'Recibiste un abono por $120.000 en tu Cuenta ****0099 de Otra Persona el 10/03/2026.',
      ['0099', 'CLP', 'checking', '2026-03-10', '120000', 'Abono de Otra Persona', 'deposit'],
    ],
    [
      'Pago de tarjeta',
      'Registramos un pago por $80.000 a tu Tarjeta de Crédito ****4321 el 10/03/2026.',
      ['4321', 'CLP', 'credit_card', '2026-03-10', '80000', 'Pago de tarjeta de crédito', 'card_payment'],
    ],
  ])('%s', (subject, text, expected) => {
    const section = read(mail(subject, text)) as SourceSection
    const { ref, unit, products } = section.account
    expect([ref, unit, products[0], ...(summary(section)[0] ?? [])]).toEqual(expected)
  })

  it.each([
    ['Cargo en cuenta', 'cargo a cuenta', 'checking'],
    ['Compra con tarjeta de crédito', 'tarjeta de crédito', 'credit_card'],
  ])('lee el aviso autenticado de Edwards %s', (subject, product, expected) => {
    const text = `Se ha realizado una compra por $2.340 con ${product} ****0088 en TIENDA EJEMPLO el 10/03/2026 10:00.`
    const from = PUBLIC_BANK_NOTIFICATION_SENDERS[0]
    const section = read(mail(subject, text, { from })) as SourceSection
    expect(section.account).toMatchObject({
      ref: '0088',
      unit: 'CLP',
      products: expected === 'credit_card' ? ['credit_card'] : ['checking', 'demand'],
    })
    expect(section.movements[0]).toMatchObject({ amount: { minor: '2340' }, direction: 'out', nature: 'purchase' })
    expect(read(mail(subject, text, { from, authenticated: false }))).toEqual({ code: 'format_unrecognized' })
  })

  it('toma el origen de una transferencia propia y conserva un único aviso', () => {
    const from = PUBLIC_BANK_NOTIFICATION_SENDERS[1]
    const text = [
      'Comprobante de transferencia entre tus cuentas',
      'Origen',
      'Tipo de cuenta Cuenta Vista',
      'Número de cuenta 00-000-00088-01',
      'Destino',
      'Tipo de cuenta Cuenta Corriente',
      'Número de cuenta 00-000-00044-01',
      'Monto $12.340',
      'Fecha y hora:',
      'Martes 10 de marzo de 2026 10:00',
    ].join('\n')
    const section = read(mail('Transferencia entre mis cuentas', text, { from })) as SourceSection
    expect(section.account).toMatchObject({ ref: '8801', products: ['demand'] })
    expect(section.movements).toHaveLength(1)
    expect(section.movements[0]).toMatchObject({ direction: 'out', nature: 'transfer', amount: { minor: '12340' } })
  })

  it('una compra en cuotas informa el total, no la cuota', () => {
    const text = 'compra por $90.000 en 3 cuotas con cargo a Tarjeta de Crédito ****4321 en TIENDA el 10/03/2026 19:21'
    const section = read(mail('Compra realizada con tu Tarjeta', text)) as SourceSection
    expect(section.movements[0]).toMatchObject({ amount: { minor: '90000' }, installment: { part: 'whole', count: 3 } })
  })

  it('no lee un remitente parecido ni uno sin autenticar', () => {
    const text = 'compra por $1.000 con cargo a Cuenta ****0099 en COMERCIO el 10/03/2026 10:00'
    for (const extra of [
      { authenticated: false },
      { from: ['avisos', 'bancochile.cl.example.com'].join('@') },
      { from: ['avisos', 'mibancochile.cl'].join('@') },
    ]) {
      expect(read(mail('Cargo en Cuenta', text, extra))).toEqual({ code: 'format_unrecognized' })
    }
    expect(read(mail('Cartola cuenta corriente', text))).toEqual({ code: 'format_unrecognized' })
  })

  it('un aviso que cambió de forma se distingue de un mensaje cualquiera', () => {
    expect(read(mail('Cargo en Cuenta', 'Otro texto'))).toMatchObject({ detail: 'banco-de-chile.avisos' })
    const future = 'compra por $1.000 con cargo a Cuenta ****0099 en COMERCIO el 11/04/2026 10:00'
    expect(read(mail('Cargo en Cuenta', future))).toMatchObject({ detail: 'banco-de-chile.avisos' })
  })
})

it('declara sus capacidades y en qué se basa cada formato', () => {
  const [profile] = INSTITUTION_PROFILES
  expect(InstitutionProfileSchema.parse(profile)).toMatchObject({ id: 'banco-de-chile', name: 'Banco de Chile' })
  // Nada de esto se comprobó con un documento del banco.
  expect(profile?.sources.some(({ evidence }) => evidence === 'issuer')).toBe(false)
})

describe('avisos adicionales de Outlook', () => {
  const [edwards, chile] = PUBLIC_BANK_NOTIFICATION_SENDERS
  const cases = [
    [
      chile,
      'Transferencias de Fondos a Medio de Pago Fintoc',
      'Desde su Cuenta Corriente 123456789.\nFecha 10/06/2026\nMonto $12.000',
      'out',
      'transfer',
      '6789',
    ],
    [
      chile,
      'Pago de Tarjeta de Crédito Nacional',
      'Origen\nTipo de cuenta Cuenta Vista\nN° de cuenta 10-000-01234-56\nDestino\nN° de tarjeta ********9876\nTotal $67.450\nMonto $12.000\nFecha y Hora:\nMiércoles 10 de junio de 2026 10:00',
      'out',
      'card_payment',
      '3456',
    ],
    [
      chile,
      'Aviso de transferencia de fondos',
      'Ha efectuado una transferencia de fondos a tu cuenta.\n  Fecha 10/06/2026\nCuenta destino Cuenta Corriente\n\n  1234-5678\nMonto $12.000',
      'in',
      'transfer',
      '5678',
    ],
    [
      chile,
      'Comprobante de Retiro Depósito',
      'Cuenta Destino *****5678\nTipo Cuenta Cuenta Corriente\nMonto 12.000\nFecha y Hora:\nMiércoles 10 de junio de 2026 10:00',
      'in',
      'transfer',
      '5678',
    ],
    [
      edwards,
      'Giro con Tarjeta de Débito',
      'Giro en Cajero por $12.000 con cargo a Cuenta ****5678 el 10/06/2026',
      'out',
      'withdrawal',
      '5678',
    ],
  ] as const
  it.each(cases)(
    'lee el aviso %s %s con fecha, signo y cuenta del movimiento',
    (from, subject, text, direction, nature, ref) => {
      const message = {
        from,
        subject,
        text,
        receivedAt: '2026-06-10T17:00:00.000Z',
        authenticated: true,
      } as MailMessage
      const sources = CATALOG.institutions.flatMap((institution) => institution.mails)
      const adapter = sources.find((source) => source.recognizes(message))
      expect(adapter?.recognizes({ ...message, authenticated: false })).toBeNull()
      if (!adapter) throw new Error('lector no encontrado')
      const section = only(expectOk(adapter.parse(message)))
      expect(section.account.ref).toBe(ref)
      expect(section.movements[0]).toMatchObject({ direction, nature, amount: { minor: '12000', unit: 'CLP' } })
    },
  )
})
