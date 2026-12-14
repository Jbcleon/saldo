// Datos sintéticos y deterministas. Instituciones, cuentas y comercios son ficticios.
import {
  AccountIdSchema,
  type AppliedQuote,
  EntryIdSchema,
  type Movement,
  money,
  type ProductKind,
  type UnitCode,
} from '@/contracts'

export const DEMO_TODAY = '2026-12-12'
export const DEMO_OPENED_ON = '2026-01-01'
/** 1 USD = 950 CLP, tasa inventada para la demostración. */
export const DEMO_USD_CLP = 950n

/** El 12 de diciembre de 2026 es sábado: la última cotización es la del viernes y se presenta como referencia. */
export const DEMO_USD_QUOTE: AppliedQuote = {
  quote: {
    base: 'USD',
    quote: 'CLP',
    rate: DEMO_USD_CLP.toString(),
    date: '2026-12-11',
    source: 'official',
    reference: 'tasa inventada para la demostración',
  },
  role: 'reference',
}

const uuid = (group: number, n: number) =>
  `00000000-0000-4000-8${String(group).padStart(3, '0')}-${String(n).padStart(12, '0')}`

export type DemoAccount = {
  id: ReturnType<typeof AccountIdSchema.parse>
  name: string
  institution: string | null
  productKind: ProductKind
  unit: UnitCode
  /** `null` es un saldo desconocido. */
  balance: bigint | null
  outdated?: boolean
  lastPostedOn: string | null
}

const account = (n: number, rest: Omit<DemoAccount, 'id'>): DemoAccount => ({
  id: AccountIdSchema.parse(uuid(1, n)),
  ...rest,
})

const BANK = 'Banco Ejemplo'
const COOP = 'Cooperativa Demo'

export const DEMO_ACCOUNTS: DemoAccount[] = [
  account(1, {
    name: 'Cuenta corriente',
    institution: BANK,
    productKind: 'checking',
    unit: 'CLP',
    balance: 1_482_350n,
    lastPostedOn: '2026-12-12',
  }),
  account(2, {
    name: 'Cuenta vista',
    institution: COOP,
    productKind: 'demand',
    unit: 'CLP',
    balance: 214_900n,
    lastPostedOn: '2026-12-10',
  }),
  account(3, {
    name: 'Billetera',
    institution: null,
    productKind: 'cash',
    unit: 'CLP',
    balance: 35_000n,
    lastPostedOn: '2026-12-06',
  }),
  account(4, {
    name: 'Ahorro de emergencia',
    institution: BANK,
    productKind: 'savings',
    unit: 'CLP',
    balance: 2_600_000n,
    lastPostedOn: '2026-12-01',
  }),
  account(5, {
    name: 'Ahorro en dólares',
    institution: BANK,
    productKind: 'savings',
    unit: 'USD',
    balance: 125_000n,
    lastPostedOn: '2026-11-18',
  }),
  account(6, {
    name: 'Fondo de inversión',
    institution: 'Administradora Ficticia',
    productKind: 'investment',
    unit: 'CLP',
    balance: 3_420_000n,
    outdated: true,
    lastPostedOn: '2026-10-31',
  }),
  account(7, {
    name: 'Préstamo a un familiar',
    institution: null,
    productKind: 'loan_granted',
    unit: 'CLP',
    balance: null,
    lastPostedOn: null,
  }),
  account(8, {
    name: 'Tarjeta Demo',
    institution: BANK,
    productKind: 'credit_card',
    unit: 'CLP',
    balance: 486_720n,
    lastPostedOn: '2026-12-11',
  }),
  account(9, {
    name: 'Crédito de consumo',
    institution: COOP,
    productKind: 'consumer_loan',
    unit: 'CLP',
    balance: 2_150_000n,
    lastPostedOn: '2026-12-05',
  }),
]

type Row = [
  date: string,
  kind: Movement['kind'],
  status: Movement['status'],
  description: string,
  account: number,
  amount: bigint,
  category: string | null,
  counter?: string,
]

const ROWS: Row[] = [
  ['2026-12-12', 'expense', 'needs_review', 'Cargo sin identificar', 1, -18_990n, null],
  ['2026-12-12', 'expense', 'confirmed', 'Feria del barrio', 1, -23_400n, 'Alimentación'],
  ['2026-12-11', 'expense', 'provisional', 'Librería Austral Demo', 8, -32_990n, 'Educación'],
  ['2026-12-11', 'expense', 'needs_review', 'Posible cobro duplicado de streaming', 8, -7_990n, 'Suscripciones'],
  ['2026-12-10', 'expense', 'confirmed', 'Farmacia de turno', 2, -12_650n, 'Salud'],
  ['2026-12-09', 'expense', 'confirmed', 'Cuenta de la luz', 1, -41_230n, 'Cuentas del hogar'],
  ['2026-12-08', 'refund', 'confirmed', 'Devolución tienda de ropa', 8, 19_990n, 'Vestuario'],
  ['2026-12-06', 'expense', 'confirmed', 'Café de la esquina', 3, -4_800n, 'Comida fuera'],
  ['2026-12-05', 'debt_payment', 'reconciled', 'Cuota crédito de consumo', 1, -118_500n, null, 'Crédito de consumo'],
  ['2026-12-04', 'expense', 'confirmed', 'Supermercado La Cordillera', 8, -86_430n, 'Alimentación'],
  ['2026-12-03', 'expense', 'reversed', 'Cobro anulado por el comercio', 1, -9_900n, 'Transporte'],
  ['2026-12-02', 'expense', 'reconciled', 'Arriendo', 1, -420_000n, 'Vivienda'],
  ['2026-12-01', 'own_transfer', 'reconciled', 'Traspaso a ahorro', 1, -200_000n, null, 'Ahorro de emergencia'],
  ['2026-12-01', 'income', 'reconciled', 'Sueldo de demostración', 1, 1_850_000n, 'Sueldo'],
  ['2026-11-29', 'expense', 'confirmed', 'Carga de tarjeta de transporte', 2, -15_000n, 'Transporte'],
  ['2026-11-27', 'expense', 'confirmed', 'Internet del hogar', 1, -22_990n, 'Cuentas del hogar'],
  ['2026-11-25', 'debt_payment', 'reconciled', 'Pago Tarjeta Demo', 1, -312_480n, null, 'Tarjeta Demo'],
  ['2026-11-22', 'expense', 'confirmed', 'Ferretería El Maestro', 8, -27_350n, 'Vivienda'],
  ['2026-11-20', 'expense', 'confirmed', 'Dentista', 8, -65_000n, 'Salud'],
  ['2026-11-18', 'income', 'confirmed', 'Intereses de ahorro', 4, 6_420n, 'Intereses'],
  ['2026-11-15', 'expense', 'confirmed', 'Supermercado La Cordillera', 8, -92_110n, 'Alimentación'],
  ['2026-11-12', 'expense', 'confirmed', 'Cine con amistades', 2, -11_000n, 'Ocio'],
  ['2026-11-09', 'expense', 'confirmed', 'Cuenta del agua', 1, -18_760n, 'Cuentas del hogar'],
  ['2026-11-02', 'expense', 'reconciled', 'Arriendo', 1, -420_000n, 'Vivienda'],
  ['2026-11-01', 'income', 'reconciled', 'Sueldo de demostración', 1, 1_850_000n, 'Sueldo'],
]

export const DEMO_MOVEMENTS: (Movement & { accountId: DemoAccount['id'] })[] = ROWS.map(
  ([date, kind, status, description, accountNumber, amount, category, counter], index) => {
    const owner = DEMO_ACCOUNTS[accountNumber - 1]
    if (!owner) throw new Error('cuenta de demostración inexistente')
    const posted = status === 'needs_review' || status === 'provisional' ? null : date
    return {
      id: uuid(2, index + 1),
      entryId: posted ? EntryIdSchema.parse(uuid(3, index + 1)) : null,
      kind,
      status,
      // Lo que espera revisión llegó de un documento; lo conciliado además coincidió con uno.
      origin: status === 'reconciled' ? 'reconciled' : posted ? 'manual' : 'imported',
      occurredOn: date,
      postedOn: posted,
      description,
      accountId: owner.id,
      accountName: owner.name,
      counterAccountName: counter ?? null,
      category,
      amount: money('CLP', amount),
      quotes: [],
    }
  },
)
