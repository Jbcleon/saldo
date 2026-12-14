import type { OfxElement, SourceAdapter, SourceDocument } from '@/application/ingestion/adapters'
import {
  type CalendarDate,
  CalendarDateSchema,
  fail,
  type ImportNotice,
  type MovementNature,
  ok,
  type ParsedSource,
  type ProductKind,
  type Result,
  type SourceProfile,
  type SourceSection,
  UNIT_CODES,
  type UnitCode,
} from '@/contracts'
import { clip, foldText } from '@/domain/ingestion/text'
import { lastDigits, movementOf, unreadableRow } from '../rows'
import { parseAmount, toMoney } from '../values'

/** Tipos de OFX 2.2, sección 11.4.4.3. Los demás no dicen qué fue. */
const NATURES: Readonly<Record<string, MovementNature>> = {
  ...{ POS: 'purchase', DEBIT: 'other', PAYMENT: 'other', CREDIT: 'other', DEP: 'deposit', DIRECTDEP: 'deposit' },
  ...{ ATM: 'withdrawal', CASH: 'withdrawal', XFER: 'transfer', INT: 'interest', SRVCHG: 'fee', FEE: 'fee' },
}
const PRODUCTS = {
  CHECKING: ['checking', 'demand'],
  SAVINGS: ['savings'],
  CREDITLINE: ['personal_loan', 'consumer_loan'],
} satisfies Record<string, ProductKind[]>

const child = (element: OfxElement | undefined, name: string) => element?.children.find((item) => item.name === name)
const dataOf = (element: OfxElement | undefined, name: string) => child(element, name)?.value ?? ''

function* descendants(element: OfxElement, names: readonly string[]): Generator<OfxElement> {
  if (names.includes(element.name)) yield element
  for (const item of element.children) yield* descendants(item, names)
}

/** `AAAAMMDD` seguido de una hora y una zona opcionales. Es la fecha que escribió el emisor: no se cambia de zona. */
const dateOf = (text: string): CalendarDate | null => {
  const [, year, month, day] = text.match(/^(\d{4})(\d{2})(\d{2})/) ?? []
  return CalendarDateSchema.safeParse(`${year}-${month}-${day}`).data ?? null
}

/** Hay emisores que informan la operación con una fecha posterior a su contabilización. */
const earliest = (...dates: [CalendarDate, CalendarDate]) => dates.sort()[0] as CalendarDate

/** OFX usa punto o coma solo para separar decimales, nunca miles. */
const amountOf = (text: string, unit: UnitCode) => parseAmount(text.replace(',', '.'), unit, 'en')

function sectionOf(statement: OfxElement, position: number, notices: ImportNotice[]): SourceSection | null {
  const card = statement.name === 'CCSTMTRS'
  const account = child(statement, card ? 'CCACCTFROM' : 'BANKACCTFROM')
  const unit = UNIT_CODES.find((code) => code === dataOf(statement, 'CURDEF').toUpperCase())
  const type = dataOf(account, 'ACCTTYPE').toUpperCase()
  if (unit === undefined) return null
  const list = child(statement, 'BANKTRANLIST')
  const transactions = list?.children.filter(({ name }) => name === 'STMTTRN') ?? []
  const movements = transactions.flatMap((transaction, index) => {
    const locator = `Cuenta ${position + 1}, movimiento ${index + 1}`
    const postedOn = dateOf(dataOf(transaction, 'DTPOSTED'))
    const occurredOn = dateOf(dataOf(transaction, 'DTUSER')) ?? postedOn
    const minor = amountOf(dataOf(transaction, 'TRNAMT'), unit)
    const type = dataOf(transaction, 'TRNTYPE').toUpperCase()
    const movement =
      postedOn === null || occurredOn === null || minor === null
        ? null
        : movementOf({
            ...{ unit, minor, postedOn, locator },
            occurredOn: earliest(occurredOn, postedOn),
            externalId: clip(dataOf(transaction, 'FITID'), 120) || null,
            description: dataOf(transaction, 'NAME') || dataOf(transaction, 'MEMO') || type,
            nature: NATURES[type] ?? 'other',
          })
    if (movement === null) notices.push(unreadableRow(locator))
    return movement === null ? [] : [movement]
  })
  const [from, to] = [dateOf(dataOf(list, 'DTSTART')), dateOf(dataOf(list, 'DTEND'))]
  const balance = amountOf(dataOf(child(statement, 'LEDGERBAL'), 'BALAMT'), unit)
  return {
    account: {
      ref: lastDigits(dataOf(account, 'ACCTID')),
      unit,
      products: card ? ['credit_card'] : (PRODUCTS[type as keyof typeof PRODUCTS] ?? ['checking', 'demand', 'savings']),
    },
    period: from !== null && to !== null && from <= to ? { from, to } : null,
    opening: null,
    closing: balance === null ? null : toMoney(unit, card ? -balance : balance),
    statement: null,
    movements,
  }
}

function parse({ content }: SourceDocument): Result<ParsedSource> {
  if (content.kind !== 'ofx') return fail('format_unrecognized')
  const notices: ImportNotice[] = []
  const sections = [...descendants(content.root, ['STMTRS', 'CCSTMTRS'])].flatMap((statement, index) => {
    const section = sectionOf(statement, index, notices)
    if (section === null) notices.push({ code: 'section_unsupported', locator: `Cuenta ${index + 1}` })
    return section === null ? [] : [section]
  })
  return sections.length === 0
    ? fail('format_unrecognized')
    : ok({ issuedOn: null, sections, notices: notices.slice(0, 200) })
}

/** Lector de OFX para una institución. El formato es el mismo para todas; solo cambia cómo se nombra cada una. */
export const ofxAdapter = (
  profile: Pick<SourceProfile, 'id' | 'label' | 'evidence'>,
  organization: RegExp,
): SourceAdapter<SourceDocument> => ({
  profile: {
    ...profile,
    ...{ channel: 'file', formats: ['ofx'], products: ['checking', 'demand', 'savings', 'credit_card'] },
    provides: ['movements', 'balances'],
  },
  version: 1,
  recognizes: ({ content }) => {
    if (content.kind !== 'ofx') return null
    const [institution] = descendants(content.root, ['FI'])
    return organization.test(foldText(dataOf(institution, 'ORG'))) ? 'certain' : 'possible'
  },
  parse,
})
