// Datos inventados para la base local. Ningún valor corresponde a una publicación, un banco ni una persona reales.

const REFERENCE = 'Valor sintético de desarrollo'
const OPENED_ON = '2026-01-02'
/** Días posteriores a hoy que ya tienen valor, para no depender de volver a ejecutar el script a diario. */
const DAYS_AHEAD = 60

/**
 * UF para todos los días y dólar observado para los hábiles, desde el 1 de enero de 2026 hasta `DAYS_AHEAD` días después
 * de hoy. La serie depende solo de la fecha: repetirla no cambia lo publicado, y una corrección manual se respeta.
 */
export async function publishQuotes(client, migrator) {
  await client.query(`set local session authorization ${migrator}`)
  await client.query(
    `with days as (
       select day::date as day, day::date - date '2026-01-01' as n
       from generate_series(date '2026-01-01', (now() at time zone 'America/Santiago')::date + $1::int, '1 day') day
     )
     insert into public.official_quotes (provider, base, quote, rate, published_for, reference)
     select 'sii_uf', 'CLF', 'CLP', 39000 + n * 3.27, day, $2 from days
     union all
     select 'bcch_fx', 'USD', 'CLP', 940 + (n * 37 % 41) * 0.85, day, $2 from days where extract(isodow from day) < 6
     on conflict (provider, base, quote, published_for) where revoked_at is null do nothing`,
    [DAYS_AHEAD, REFERENCE],
  )
  await client.query('set local session authorization default')
}

const CATEGORIES = {
  Alimentación: ['Supermercado', 'Restaurantes'],
  Hogar: ['Arriendo o dividendo', 'Servicios básicos', 'Internet y teléfono'],
  Transporte: ['Combustible', 'Transporte público'],
  Salud: ['Farmacia', 'Consultas'],
  Ocio: ['Suscripciones', 'Salidas'],
  Ingresos: ['Sueldo', 'Otros ingresos'],
}

/** `balance` es el saldo natural en la unidad menor: en un pasivo, lo que se debe. `null` es desconocido. */
const ACCOUNTS = [
  { name: 'Cuenta corriente', institution: 'Banco Ejemplo', productKind: 'checking', unit: 'CLP', balance: 1_250_000n },
  { name: 'Ahorro', institution: 'Banco Ejemplo', productKind: 'savings', unit: 'CLP', balance: 3_000_000n },
  { name: 'Cuenta en dólares', institution: 'Banco Ejemplo', productKind: 'demand', unit: 'USD', balance: 150_000n },
  { name: 'Efectivo', institution: null, productKind: 'cash', unit: 'CLP', balance: null },
  {
    name: 'Tarjeta de crédito',
    institution: 'Banco Ejemplo',
    productKind: 'credit_card',
    unit: 'CLP',
    balance: 185_000n,
  },
  {
    name: 'Crédito hipotecario',
    institution: 'Banco Ejemplo',
    productKind: 'mortgage',
    unit: 'CLF',
    balance: 18_500_000n,
  },
]
const SCALES = { CLP: 0, CLF: 4, USD: 2 }
const LIABILITIES = ['credit_card', 'mortgage']
const money = (unit, minor) => ({ unit, scale: SCALES[unit], minor: String(minor) })

/** Publicación aplicable a la apertura, con la forma del contrato. */
async function quoteOf(client, unit) {
  const { rows } = await client.query(
    `select provider, rate::text, reference from public.official_quotes
     where base = $1 and quote = 'CLP' and published_for = $2 and revoked_at is null`,
    [unit, OPENED_ON],
  )
  const { provider, rate, reference } = rows[0]
  return { base: unit, quote: 'CLP', rate, date: OPENED_ON, source: 'official', reference, provider }
}

async function openingOf(client, { productKind, unit, balance }) {
  if (balance === null) return null
  const signed = LIABILITIES.includes(productKind) ? -balance : balance
  const fx = unit === 'CLP' ? null : await quoteOf(client, unit)
  const { rows } = await client.query(
    `select round($1::numeric * $2::numeric / (10::numeric ^ $3::int))::text as book`,
    [String(signed), fx?.rate ?? '1', SCALES[unit]],
  )
  const book = BigInt(rows[0].book)
  const equity = money('CLP', -book)
  return {
    kind: 'opening',
    occurredOn: OPENED_ON,
    postedOn: OPENED_ON,
    description: 'Saldo inicial',
    bookUnit: 'CLP',
    postings: [
      { account: { kind: 'opening' }, amount: money(unit, signed), bookAmount: money('CLP', book), fx },
      { account: { kind: 'system', role: 'opening_balance' }, amount: equity, bookAmount: equity, fx: null },
    ],
    relatedEntryId: null,
    unmeasuredFx: [],
    unmeasuredUf: [],
  }
}

/**
 * Categorías y, salvo que se pida lo contrario, cuentas iniciales, por las mismas RPC que usa la aplicación: la base
 * recalcula y valida cada apertura. Solo si todavía no hay ninguna, para no rehacer lo que se cambió a mano.
 */
export async function seedOwner(client, subject, { accounts = true } = {}) {
  await client.query('set local role authenticated')
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: subject, role: 'authenticated' }),
  ])
  const rpc = async (name, request) =>
    (await client.query(`select public.${name}($1::jsonb) as data`, [JSON.stringify(request)])).rows[0].data
  const created = { categories: 0, accounts: 0 }
  if ((await rpc('list_categories', {})).length === 0) {
    for (const [name, children] of Object.entries(CATEGORIES)) {
      const { id } = await rpc('create_category', { name, parentId: null })
      for (const child of children) await rpc('create_category', { name: child, parentId: id })
      created.categories += 1 + children.length
    }
  }
  if (accounts && (await rpc('list_accounts', {})).length === 0) {
    for (const [index, account] of ACCOUNTS.entries()) {
      const { name, institution, productKind, unit, balance } = account
      await rpc('open_account', {
        idempotency: { source: 'manual', connectionId: null, reference: `semilla-cuenta-${index + 1}` },
        account: { name, institution, productKind, unit, openedOn: OPENED_ON },
        opening: await openingOf(client, account),
        openingKnown: balance !== null,
      })
      created.accounts++
    }
  }
  return created
}
