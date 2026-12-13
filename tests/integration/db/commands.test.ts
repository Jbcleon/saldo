import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type CategoryId,
  type EntryId,
  type JournalDraft,
  money,
  type PostEntryRequest,
  type Posting,
  type RecordOperation,
  type UnitCode,
} from '@/contracts'
import { buildOpening } from '@/domain/ledger'
import { clp, INVALID_DRAFTS, system, VALID_DRAFTS } from '../../cases/journal'
import { entryId as caseEntryId } from '../../cases/operations'
import { REVERSALS } from '../../cases/reversal'
import {
  asSession,
  basisQuery,
  clpSingle,
  createDatabase,
  DAY,
  manual,
  openAccount,
  openCaseAccounts,
  post,
  prepare,
  quote,
  rawRequest,
  refund,
  single,
  type TestDatabase,
  transfer,
  UF,
  unwrap,
  user,
} from './harness'

let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let subject: string
beforeAll(async () => {
  db = await createDatabase()
})
// Cada caso parte de un propietario nuevo, con el ledger vacío.
beforeEach(async () => {
  subject = randomUUID()
  await db.provision(subject)
  ledger = db.ledger(user(subject))
})
afterAll(() => db.drop())

const savings = (minor: bigint, unit: UnitCode = 'CLP') => ({
  idempotency: manual('cuenta-1'),
  name: 'Ahorro',
  institution: null,
  productKind: 'savings' as const,
  unit,
  openedOn: '2026-01-15',
  openingBalance: money(unit, minor),
  fxQuotes: unit === 'CLP' ? [] : [quote(unit, '900')],
})
const code = (value: string) => ({ ok: false, error: expect.objectContaining({ code: value }) })
const ledgerSize = async () => {
  const { rows } = await db.admin.query(
    `select (select count(*) from private.commands c join private.identity_links l using (owner_id) where subject = $1)
       + (select count(*) from public.journal_entries e join private.identity_links l using (owner_id) where subject = $1)
       + (select count(*) from public.postings p join private.identity_links l using (owner_id) where subject = $1)
       + (select count(*) from public.audit_events a join private.identity_links l using (owner_id) where subject = $1)
       as size`,
    [subject],
  )
  return Number(rows[0].size)
}

describe('casos dorados del dominio', () => {
  const openings = Object.entries(VALID_DRAFTS).filter(([, { kind }]) => kind === 'opening')

  it.each(openings)('acepta y conserva: %s', async (_, golden) => {
    const card = golden.postings[0]?.amount.minor.startsWith('-')
    const minor = BigInt(golden.postings[0]?.amount.minor ?? 0)
    const request = unwrap(
      buildOpening(
        {
          idempotency: manual(),
          name: 'Cuenta',
          institution: null,
          productKind: card ? 'credit_card' : 'checking',
          unit: 'CLP',
          openedOn: '2026-01-15',
          openingBalance: money('CLP', card ? -minor : minor),
          fxQuotes: [],
        },
        'CLP',
      ),
    )
    const { accountId, openingEntryId } = unwrap(await ledger.openAccount(request))
    const [, equity] = golden.postings
    expect(unwrap(await ledger.entry(openingEntryId as EntryId)).postings).toEqual([
      { ...clp({ kind: 'account', id: accountId }, minor) },
      equity,
    ])
  })

  // El motor da el motivo exacto. La base solo necesita saber que no es el asiento que corresponde a la intención.
  it.each(Object.entries(INVALID_DRAFTS))('rechaza sin escribir: %s', async (_, { draft: invalid }) => {
    const { apply, opened } = await openCaseAccounts(ledger)
    const { bank, savings: savingsId, card, dollars } = opened
    const moved = money('CLP', 1_000n)
    const isForeign = invalid.postings.some(({ account: ref }) => ref.kind === 'account' && ref.id.endsWith('4'))
    const operation =
      invalid.kind === 'own_transfer'
        ? transfer('own_transfer', [bank, moved], [savingsId, moved])
        : invalid.kind === 'debt_payment'
          ? transfer('debt_payment', [bank, moved], [card, moved])
          : isForeign
            ? single('expense', dollars, money('USD', 1_000n), [quote('USD', '950')])
            : single(invalid.kind as 'expense', bank, moved)
    const request = unwrap(await prepare(ledger, operation))
    const before = await ledgerSize()
    const forged = { ...request, draft: { ...request.draft, postings: apply(invalid.postings) } }
    const { error } = await db.rpc(user(subject)).rpc('post_journal_entry', { request: forged })
    expect(error?.message).toBe('invalid_input')
    expect(await ledgerSize()).toBe(before)
    expect(unwrap(await ledger.post(request)).outcome).toBe('created')
  })

  it.each(Object.entries(REVERSALS))('reversión: %s', async (_, { steps, target, expected }) => {
    const { ids, apply } = await openCaseAccounts(ledger)
    const entries: EntryId[] = []
    const reverse = (entryId: EntryId | undefined) =>
      ledger.reverse({
        idempotency: manual(),
        entryId: entryId as EntryId,
        reversedOn: '2026-02-01',
        reason: 'Corrección',
      })
    for (const step of steps) {
      if ('reverse' in step) entries.push(unwrap(await reverse(entries[step.reverse])).entryId)
      else {
        // Estos casos usan varios valores de la UF para un mismo día: cada uno corrige al anterior.
        for (const fx of step.record.fxQuotes) if (fx.source === 'official') await db.publish(fx)
        const operation = { ...apply(step.record), idempotency: manual() }
        entries.push(unwrap(await post(ledger, operation)).entryId)
      }
      ids.set(caseEntryId(entries.length), entries.at(-1) as EntryId)
    }
    const result = await reverse(entries[target])
    if (typeof expected === 'string') return expect(result).toEqual(code(expected))
    const reversal = unwrap(await ledger.entry(unwrap(result).entryId))
    expect(reversal).toMatchObject({ kind: 'reversal', reverses: entries[target], description: 'Corrección' })
    expect(reversal.postings).toEqual(apply(expected))
    expect(unwrap(await ledger.entry(entries[target] as EntryId)).reversedBy).toBe(reversal.id)
  })
})

describe('idempotencia', () => {
  let bank: AccountId
  let request: PostEntryRequest
  const prepared = async (amount: bigint, changes: Partial<RecordOperation> = {}) =>
    unwrap(
      await prepare(ledger, {
        ...clpSingle('expense', bank, amount),
        idempotency: manual('cartola-1'),
        ...changes,
      } as RecordOperation),
    )
  beforeEach(async () => {
    bank = await openAccount(ledger, 'checking', 'CLP')
    request = await prepared(500n)
  })

  it('un reintento idéntico devuelve el resultado original y no escribe', async () => {
    const first = unwrap(await ledger.post(request))
    const before = await ledgerSize()
    for (let i = 0; i < 3; i++) {
      expect(unwrap(await ledger.post(request))).toEqual({ outcome: 'replayed', entryId: first.entryId })
    }
    expect(await ledgerSize()).toBe(before)
  })

  it('el orden de las claves del JSON no cambia la huella', async () => {
    const first = unwrap(await ledger.post(request))
    const reversed = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reversed)
        : value !== null && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([k, v]) => [k, reversed(v)]),
            )
          : value
    const { data } = await db.rpc(user(subject)).rpc('post_journal_entry', { request: reversed(request) })
    expect(data).toEqual({ outcome: 'replayed', entryId: first.entryId })
  })

  it.each<[string, () => Promise<PostEntryRequest>]>([
    ['importe', () => prepared(501n)],
    ['fecha', () => prepared(500n, { postedOn: '2026-01-20' })],
    ['descripción', () => prepared(500n, { description: 'Otro comercio' })],
  ])('la misma clave con otro contenido es un conflicto: %s', async (_, change) => {
    unwrap(await ledger.post(request))
    const before = await ledgerSize()
    expect(await ledger.post(await change())).toEqual(code('idempotency_conflict'))
    expect(await ledgerSize()).toBe(before)
  })

  it('la misma clave en otro comando es un conflicto', async () => {
    const { entryId } = unwrap(await ledger.post(request))
    const reversal = { idempotency: request.idempotency, entryId, reversedOn: '2026-02-01', reason: 'x' }
    expect(await ledger.reverse(reversal)).toEqual(code('idempotency_conflict'))
  })

  it('un intento fallido no consume la clave', async () => {
    const invalid = { ...request, draft: { ...request.draft, bookUnit: 'USD' as const } }
    expect(await ledger.post(invalid)).toEqual(code('invalid_input'))
    expect(unwrap(await ledger.post(request)).outcome).toBe('created')
  })

  it('la clave incluye fuente y conexión, y la conexión debe ser propia y estar vigente', async () => {
    const connect = async (owner: string, source: string) =>
      (
        await db.admin.query(
          `insert into public.connections (owner_id, source, label)
           select owner_id, $2, 'Sintética' from private.identity_links where subject = $1 returning id`,
          [owner, source],
        )
      ).rows[0].id as string
    const [one, two] = [await connect(subject, 'file'), await connect(subject, 'file')]
    const from = (connectionId: string, source: 'file' | 'email' = 'file') =>
      ledger.post({ ...request, idempotency: { source, connectionId, reference: 'cartola-1' } })

    const created = [unwrap(await ledger.post(request))]
    for (const connection of [one, two]) {
      request = await prepared(500n)
      created.push(unwrap(await from(connection)))
    }
    expect(new Set(created.map(({ entryId }) => entryId)).size).toBe(3)
    expect(unwrap(await from(one)).outcome).toBe('replayed')
    expect(await from(one, 'email')).toEqual(code('not_found'))

    const other = randomUUID()
    await db.provision(other)
    expect(await from(await connect(other, 'file'))).toEqual(code('not_found'))

    // Revocar impide registrar algo nuevo, pero un reintento de lo ya registrado sigue respondiendo lo mismo.
    await db.admin.query('update public.connections set revoked_at = now() where id = $1', [one])
    expect(unwrap(await from(one)).outcome).toBe('replayed')
    const fresh = { source: 'file' as const, connectionId: one, reference: 'cartola-2' }
    expect(await ledger.post({ ...request, idempotency: fresh })).toEqual(code('not_found'))
  })

  it('abrir una cuenta también es idempotente', async () => {
    const open = unwrap(buildOpening(savings(1_000n), 'CLP'))
    const first = unwrap(await ledger.openAccount(open))
    expect(first).toMatchObject({ outcome: 'created', openingEntryId: expect.any(String) })
    expect(unwrap(await ledger.openAccount(open))).toEqual({ ...first, outcome: 'replayed' })
    const another = { ...open, opening: null, openingKnown: false }
    expect(await ledger.openAccount(another)).toEqual(code('idempotency_conflict'))
    expect(unwrap(await ledger.accounts())).toHaveLength(2)
  })
})

describe('saldos leídos por el dominio', () => {
  let [bank, dollars, dollarSavings] = [] as unknown as [AccountId, AccountId, AccountId]
  beforeEach(async () => {
    bank = await openAccount(ledger, 'checking', 'CLP')
    dollars = await openAccount(ledger, 'checking', 'USD')
    dollarSavings = await openAccount(ledger, 'savings', 'USD')
  })
  const buy = (usd: bigint, rate: string, spent: bigint) =>
    transfer('own_transfer', [bank, money('CLP', spent)], [dollars, money('USD', usd)], [quote('USD', rate)])
  const sell = (usd: bigint, rate: string, received: bigint) =>
    transfer('own_transfer', [dollars, money('USD', usd)], [bank, money('CLP', received)], [quote('USD', rate)])
  const position = async (id = dollars) =>
    unwrap(await ledger.operationBasis({ accountIds: [id], quotesOn: '2026-01-15', relatedEntryId: null })).accounts[0]
  const forge = async (request: PostEntryRequest, postings: Posting[]) =>
    ledger.post({ ...request, draft: { ...request.draft, postings } })

  it('una versión antigua se rechaza sin escribir y la misma clave sirve al recalcular', async () => {
    unwrap(await post(ledger, buy(10_000n, '900', 90_000n)))
    const next = sell(1_000n, '900', 9_000n)
    const stale = unwrap(await prepare(ledger, next))
    unwrap(await post(ledger, buy(10_000n, '1000', 100_000n)))
    const before = await ledgerSize()
    expect(await ledger.post(stale)).toEqual(code('stale_position'))
    expect(await ledgerSize()).toBe(before)

    const retried = unwrap(await prepare(ledger, next))
    const { entryId } = unwrap(await ledger.post(retried))
    // `basis` quedó obsoleto al escribir, pero el reintento se reconoce antes de compararlo.
    expect(unwrap(await ledger.post(retried))).toEqual({ outcome: 'replayed', entryId })
    // Quien perdió la respuesta puede recalcular antes de reintentar: cambian el costo y las partidas, no la intención.
    unwrap(await post(ledger, buy(10_000n, '1100', 110_000n)))
    const recalculated = unwrap(await prepare(ledger, next))
    expect(recalculated.draft.postings).not.toEqual(retried.draft.postings)
    expect(unwrap(await ledger.post(recalculated))).toEqual({ outcome: 'replayed', entryId })
  })

  it('la versión sube con cada asiento y también con las reversiones', async () => {
    expect(await position()).toMatchObject({ version: 0, openingKnown: true })
    const { entryId } = unwrap(await post(ledger, buy(10_000n, '900', 90_000n)))
    expect(await position()).toMatchObject({ version: 1, quantity: { minor: '10000' }, cost: { minor: '90000' } })
    unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'Error' }))
    expect(await position()).toMatchObject({ version: 2, quantity: { minor: '0' }, cost: { minor: '0' } })
  })

  it('exige declarar exactamente las cuentas del asiento', async () => {
    const request = unwrap(await prepare(ledger, buy(10_000n, '900', 90_000n)))
    const [one] = request.basis.positions
    if (one === undefined) throw new Error('faltan posiciones')
    for (const positions of [[], [one], [one, { accountId: dollarSavings, version: 0 }]]) {
      expect(await ledger.post({ ...request, basis: { ...request.basis, positions } })).toEqual(code('invalid_input'))
    }
  })

  it('ninguna cuenta supera el rango de un importe, tampoco en la moneda base ni al revertir', async () => {
    const max = 2n ** 63n - 1n
    const income = unwrap(await post(ledger, clpSingle('income', bank, max)))
    const request = unwrap(await prepare(ledger, clpSingle('expense', bank, 1n)))
    const more = { ...request.draft, kind: 'income', intent: { ...request.draft.intent, type: 'income' } }
    const { error } = await db.rpc(user(subject)).rpc('post_journal_entry', { request: { ...request, draft: more } })
    expect(error?.message).toBe('out_of_range')
    const spent = unwrap(await post(ledger, clpSingle('expense', bank, max)))
    unwrap(await post(ledger, clpSingle('expense', bank, max)))
    const reversal = { idempotency: manual(), reversedOn: '2026-02-01', reason: 'Error' }
    expect(await ledger.reverse({ ...reversal, entryId: income.entryId })).toEqual(code('out_of_range'))
    expect(unwrap(await ledger.reverse({ ...reversal, entryId: spent.entryId })).outcome).toBe('created')
  })

  describe('costo promedio ponderado', () => {
    // 100 USD a 900 y 100 a 1.000: el costo promedio es 950.
    beforeEach(async () => {
      unwrap(await post(ledger, buy(10_000n, '900', 90_000n)))
      unwrap(await post(ledger, buy(10_000n, '1000', 100_000n)))
    })

    it('una venta realiza solo la diferencia con el promedio', async () => {
      const { entryId } = unwrap(await post(ledger, sell(10_000n, '1000', 100_000n)))
      expect(unwrap(await ledger.entry(entryId)).postings.at(-1)).toEqual(clp(system('fx_gain'), -5_000n))
      expect(await position()).toMatchObject({ quantity: { minor: '10000' }, cost: { minor: '95000' } })
    })

    it('una venta con el costo mal calculado se rechaza, aunque cuadre', async () => {
      const request = unwrap(await prepare(ledger, sell(10_000n, '1000', 100_000n)))
      const [out, into, adjustment] = request.draft.postings as [Posting, Posting, Posting]
      expect(await forge(request, [out, into])).toEqual(code('invalid_input'))
      const wrong = { ...adjustment, bookAmount: money('CLP', 4_000n) }
      expect(await forge(request, [out, into, wrong, clp(system('fx_gain'), -4_000n)])).toEqual(code('invalid_input'))
    })

    it('una transferencia en la misma moneda traslada el costo exacto, sin tasa ni diferencia', async () => {
      const moved = money('USD', 4_000n)
      const request = unwrap(await prepare(ledger, transfer('own_transfer', [dollars, moved], [dollarSavings, moved])))
      const atMarket = request.draft.postings.map(({ valuation, ...posting }) => ({
        ...posting,
        bookAmount: money('CLP', BigInt(posting.amount.minor) * 10n),
        fx: quote('USD', '1000'),
      }))
      expect(await forge(request, atMarket)).toEqual(code('invalid_input'))
      unwrap(await ledger.post(request))
      expect(await position()).toMatchObject({ quantity: { minor: '16000' }, cost: { minor: '152000' } })
      expect(await position(dollarSavings)).toMatchObject({ quantity: { minor: '4000' }, cost: { minor: '38000' } })
    })
  })

  describe('lo que un cliente no puede decidir', () => {
    const send = async (operation: RecordOperation, postings: Posting[] = []) => {
      const basis = unwrap(await ledger.operationBasis(basisQuery(operation)))
      const request = rawRequest(operation, basis, postings)
      return (await db.rpc(user(subject)).rpc('post_journal_entry', { request })).error?.message
    }
    const to = (id: AccountId, minor: bigint) => clp({ kind: 'account', id }, minor)

    it('un pago de deuda entre dos activos, ni una transferencia hacia una deuda', async () => {
      const savingsId = await openAccount(ledger, 'savings', 'CLP')
      const card = await openAccount(ledger, 'credit_card', 'CLP')
      const moved = money('CLP', 100n)
      for (const [type, target] of [
        ['debt_payment', savingsId],
        ['own_transfer', card],
      ] as const) {
        const postings = [to(bank, -100n), to(target, 100n)]
        const operation = transfer(type, [bank, moved], [target, moved])
        expect(await send(operation, postings)).toBe('invalid_input')
      }
    })

    it('una transferencia que aumenta las dos cuentas, ni una comisión negativa', async () => {
      const savingsId = await openAccount(ledger, 'savings', 'CLP')
      const moved = money('CLP', 100n)
      const operation = transfer('own_transfer', [bank, moved], [savingsId, moved])
      const postings = [to(bank, 100n), to(savingsId, 100n), clp(system('fees'), -200n)]
      expect(await send(operation, postings)).toBe('invalid_input')
      const negative = { ...operation, fee: money('CLP', -200n) } as RecordOperation
      expect(await send(negative, postings)).toBe('invalid_input')
    })

    it('una tasa oficial que nadie publicó', async () => {
      const operation = single('income', dollars, money('USD', 100n), [
        { ...quote('USD', '5000'), source: 'official', provider: 'bcch_fx', reference: 'Inventada' },
      ])
      expect(await send(operation)).toBe('review_required')
    })

    // El 23 de enero de 2026 es viernes: ni su publicación vale el jueves anterior, ni una corregida vale después.
    it.each([
      ['2026-01-22', false, 'review_required'],
      ['2026-01-23', false, 'invalid_input'],
      ['2026-01-24', false, 'invalid_input'],
      ['2026-01-23', true, 'review_required'],
    ])('una publicación del viernes usada el %s (corregida: %s) → %s', async (occurredOn, corrected, expected) => {
      const reference = randomUUID()
      const official = { ...quote('USD', '910'), source: 'official', provider: 'bcch_fx', date: '2026-01-23' } as const
      await db.publish({ ...official, reference })
      if (corrected) await db.publish({ ...official, reference: 'Corrección sintética' })
      const spent = single('income', dollars, money('USD', 100n), [{ ...official, reference }])
      // Sin partidas: lo que supera la cotización solo puede fallar por no ser el asiento de la intención.
      expect(await send({ ...spent, occurredOn, postedOn: '2026-01-26' })).toBe(expected)
    })

    it('una tasa oficial escrita de otra forma que la publicada', async () => {
      const official = { ...quote('USD', '950'), source: 'official', provider: 'bcch_fx', date: '2026-01-13' } as const
      await db.publish({ ...official, reference: 'Martes' })
      const spent = (rate: string) => ({
        ...single('income', dollars, money('USD', 100n), [{ ...official, rate, reference: 'Martes' }]),
        occurredOn: official.date,
      })
      expect(await post(ledger, spent('950.00'))).toEqual(code('review_required'))
      expect(await send(spent('950.00'))).toBe('review_required')
      unwrap(await post(ledger, spent('950')))
    })

    it('la publicación del viernes cuando el sábado tiene la suya', async () => {
      const official = { ...quote('USD', '910'), source: 'official', provider: 'bcch_fx', reference: 'Diaria' } as const
      const friday = { ...official, date: '2026-01-30' }
      await db.publish(friday)
      await db.publish({ ...official, date: '2026-01-31' })
      const spent = { ...single('income', dollars, money('USD', 100n), [friday]), occurredOn: '2026-01-31' }
      expect(await post(ledger, spent)).toEqual(code('review_required'))
      expect(await send(spent)).toBe('review_required')
    })

    it('el redondeo de un pago en UF en una transferencia entre cuentas propias', async () => {
      const funds = await openAccount(ledger, 'investment', 'CLF')
      const mortgage = await openAccount(ledger, 'mortgage', 'CLF')
      const uf = { ...UF, date: '2026-01-14', rate: '39000.55' }
      await db.publish(uf)
      const move = (type: 'own_transfer' | 'debt_payment', target: AccountId) => ({
        ...transfer(type, [bank, money('CLP', 1_000_000n)], [target, money('CLF', 256_407n)], [uf]),
        occurredOn: uf.date,
      })
      expect(await send(move('own_transfer', funds))).toBe('review_required')
      unwrap(await post(ledger, move('debt_payment', mortgage)))
    })

    it('devolver más que la compra, aunque las partidas cuadren', async () => {
      const bought = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
      const back = (minor: bigint) =>
        send(refund(bank, money('CLP', minor), bought), [to(bank, minor), clp(system('expense'), -minor)])
      expect(await back(400n)).toBeUndefined()
      expect(await back(601n)).toBe('invalid_input')
      expect(await back(600n)).toBeUndefined()
    })

    it('el costo de una transferencia cuya apertura se desconoce', async () => {
      const unknown = await openAccount(ledger, 'checking', 'USD', false)
      const moved = money('USD', 100n)
      const operation = transfer('own_transfer', [unknown, moved], [dollars, moved])
      expect(await send(operation)).toBe('review_required')
    })

    it.each([
      ['USD', 'unmeasuredFx', quote('USD', '900')],
      ['CLF', 'unmeasuredUf', UF],
    ] as const)('ocultar que una diferencia en %s no se midió', async (unit, field, fx) => {
      if (fx.source === 'official') await db.publish(fx)
      const unknown = await openAccount(ledger, 'checking', unit, false)
      const request = unwrap(await prepare(ledger, single('expense', unknown, money(unit, 100n), [fx])))
      expect(request.draft[field]).toEqual([unknown])
      const hidden = { ...request, draft: { ...request.draft, [field]: [] } }
      expect(await ledger.post(hidden)).toEqual(code('invalid_input'))
      const { entryId } = unwrap(await ledger.post(request))
      expect(unwrap(await ledger.entry(entryId))[field]).toEqual([unknown])
    })
  })
})

describe('devoluciones', () => {
  let bank: AccountId
  let purchase: EntryId
  const back = (minor: bigint, related = purchase) => refund(bank, money('CLP', minor), related)
  beforeEach(async () => {
    bank = await openAccount(ledger, 'checking', 'CLP')
    purchase = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
  })

  it('las parciales llegan hasta el total y no lo superan', async () => {
    unwrap(await post(ledger, back(400n)))
    expect(await post(ledger, back(601n))).toEqual(code('invalid_input'))
    unwrap(await post(ledger, back(600n)))
    expect(await post(ledger, back(1n))).toEqual(code('invalid_input'))
    const query = { accountIds: [bank], quotesOn: '2026-01-15', relatedEntryId: purchase }
    expect(unwrap(await ledger.operationBasis(query)).refundOf?.refunded).toMatchObject({
      amount: { minor: '1000' },
      book: { minor: '1000' },
      otherBook: { minor: '0' },
    })
  })

  it('el gasto se reduce a su valor histórico, no al de la tasa del día', async () => {
    const dollars = await openAccount(ledger, 'checking', 'USD')
    const usd = (minor: bigint) => money('USD', minor)
    const spent = unwrap(await post(ledger, single('expense', dollars, usd(10_000n), [quote('USD', '900')])))
    const request = unwrap(await prepare(ledger, refund(dollars, usd(5_000n), spent.entryId, [quote('USD', '1000')])))
    const [received, credit] = request.draft.postings as [Posting, Posting]
    expect(credit).toEqual(clp(system('expense'), -45_000n))
    const atMarket = { ...request.draft, postings: [received, clp(system('expense'), -50_000n)] }
    expect(await ledger.post({ ...request, draft: atMarket })).toEqual(code('invalid_input'))
    unwrap(await ledger.post(request))
  })

  it('en otra moneda cuenta la porción original respaldada, no lo que se liquidó', async () => {
    const dollars = await openAccount(ledger, 'checking', 'USD')
    const usd = (minor: bigint) => money('USD', minor)
    const spent = unwrap(await post(ledger, single('expense', dollars, usd(10_000n), [quote('USD', '900')])))
    const partial = (settled: bigint, portion: bigint) =>
      refund(bank, money('CLP', settled), spent.entryId, [], usd(portion))
    unwrap(await post(ledger, partial(48_000n, 5_000n)))
    const query = { accountIds: [bank], quotesOn: '2026-01-15', relatedEntryId: spent.entryId }
    expect(unwrap(await ledger.operationBasis(query)).refundOf?.refunded).toMatchObject({
      amount: usd(5_000n),
      book: money('CLP', 45_000n),
    })
    expect(await post(ledger, partial(48_000n, 5_001n))).toEqual(code('invalid_input'))
    const { entryId } = unwrap(await post(ledger, partial(44_000n, 5_000n)))
    expect(unwrap(await ledger.entry(entryId)).postings.slice(1)).toEqual([
      clp(system('expense'), -45_000n),
      clp(system('fx_loss'), 1_000n),
    ])
  })

  it('si lo ya devuelto cambió, hay que recalcular', async () => {
    const next = unwrap(await prepare(ledger, back(600n)))
    unwrap(await post(ledger, back(600n)))
    expect(await ledger.post(next)).toEqual(code('stale_position'))
    const { positions } = unwrap(await prepare(ledger, back(400n))).basis
    expect(await ledger.post({ ...next, basis: { ...next.basis, positions } })).toEqual(code('stale_position'))
  })

  it('una devolución revertida libera su importe', async () => {
    const { entryId } = unwrap(await post(ledger, back(1_000n)))
    unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'No llegó' }))
    expect(unwrap(await post(ledger, back(1_000n))).outcome).toBe('created')
  })

  it('solo se devuelve un gasto vigente', async () => {
    const { entryId } = unwrap(await post(ledger, back(100n)))
    const request = unwrap(await prepare(ledger, back(50n)))
    const onto = (relatedEntryId: EntryId) => {
      const { draft } = request
      return ledger.post({
        ...request,
        draft: { ...draft, relatedEntryId, intent: { ...draft.intent, relatedEntryId } as typeof draft.intent },
      })
    }
    expect(await onto(entryId)).toEqual(code('invalid_input'))
    expect(await onto(randomUUID() as EntryId)).toEqual(code('not_found'))
  })
})

describe('aperturas y cuentas cerradas', () => {
  const balanceOf = async (id: AccountId) => unwrap(await ledger.accounts()).find((a) => a.id === id)?.balance

  it('una apertura desconocida no es cero; revertir una conocida la vuelve desconocida', async () => {
    const unknown = { state: 'unknown', reasons: ['opening_unknown'] }
    expect(await balanceOf(await openAccount(ledger, 'checking', 'CLP', false))).toEqual(unknown)
    expect(await balanceOf(await openAccount(ledger, 'credit_card', 'CLP'))).toMatchObject({ value: { minor: '0' } })
    const opened = unwrap(await ledger.openAccount(unwrap(buildOpening(savings(1_000n), 'CLP'))))
    expect(await balanceOf(opened.accountId)).toMatchObject({ state: 'known', value: { minor: '1000' } })
    const entryId = opened.openingEntryId as EntryId
    unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'Mal digitado' }))
    expect(await balanceOf(opened.accountId)).toEqual(unknown)
  })

  it('solo acepta el asiento de apertura que corresponde al saldo', async () => {
    const open = unwrap(buildOpening(savings(10_000n, 'USD'), 'CLP'))
    const opening = open.opening as JournalDraft
    const [balance, equity] = opening.postings as [Posting, Posting]
    const changed = (changes: Partial<JournalDraft>) => ({
      ...open,
      opening: { ...opening, ...changes } as JournalDraft,
    })
    for (const wrong of [
      changed({ postings: [balance, { ...equity, account: { kind: 'system', role: 'income' } }] }),
      changed({ postings: [{ ...balance, bookAmount: money('CLP', 1n) }, clp(system('opening_balance'), -1n)] }),
      changed({ postings: [{ ...balance, fx: { ...quote('USD', '900'), date: '2026-01-10' } }, equity] }),
      changed({ occurredOn: '2026-01-16' }),
      changed({ description: 'Otra cosa' }),
      { ...open, openingKnown: false },
    ]) {
      const { error } = await db.rpc(user(subject)).rpc('open_account', { request: wrong })
      expect(['invalid_input', 'review_required']).toContain(error?.message)
    }
    // El mismo valor con otra escritura: la huella se calcula sobre el texto y después no se podría recalcular.
    const text = JSON.stringify(open).replace('"scale":2', '"scale":2.0')
    const raw = () => db.api.query('select public.open_account($1::jsonb)', [text])
    await expect(asSession(db.api, user(subject), raw)).rejects.toThrow('invalid_input')
    expect(unwrap(await ledger.accounts())).toEqual([])
    expect(unwrap(await ledger.openAccount(open)).outcome).toBe('created')
  })

  it('una cuenta cerrada no recibe asientos ni reversiones, y su identidad no cambia', async () => {
    const id = await openAccount(ledger, 'checking', 'CLP')
    const { entryId } = unwrap(await post(ledger, clpSingle('income', id, 1_000n)))
    unwrap(await post(ledger, clpSingle('expense', id, 1_000n)))
    const next = unwrap(await prepare(ledger, clpSingle('expense', id, 1n)))
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: id, closedOn: '2026-03-01' }))
    expect(await ledger.post(next)).toEqual(code('account_closed'))
    expect(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-03-02', reason: 'Tarde' })).toEqual(
      code('account_closed'),
    )
    await expect(db.admin.query(`update public.accounts set unit = 'USD' where id = $1`, [id])).rejects.toThrow()
    for (const reopened of ['null', `'2026-04-01'`])
      await expect(
        db.admin.query(`update public.accounts set closed_on = ${reopened} where id = $1`, [id]),
      ).rejects.toThrow(/definitivo/)
  })
})

// En dólares a una tasa ínfima solo la cantidad sale de rango; el costo sigue siendo pequeño.
it.each([
  ['CLP', []],
  ['USD', [quote('USD', '0.000000000001')]],
] as const)('una reversión no puede dejar un saldo en %s fuera de rango', async (unit, quotes) => {
  const id = await openAccount(ledger, 'checking', unit)
  const move = async (type: 'expense' | 'income') =>
    unwrap(await post(ledger, single(type, id, money(unit, 9_000_000_000_000_000_000n), [...quotes]))).entryId
  const entryId = await move('expense')
  await move('income')
  await move('income')
  const request = { idempotency: manual(), entryId, reversedOn: DAY, reason: 'Error' }
  expect(await ledger.reverse(request)).toEqual(code('out_of_range'))
})

describe('clasificación', () => {
  it('cambia de categoría con historial y sin tocar el asiento', async () => {
    const bank = await openAccount(ledger, 'checking', 'CLP')
    const { entryId } = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n)))
    const original = unwrap(await ledger.entry(entryId))
    const { rows } = await db.admin.query(
      `insert into public.categories (owner_id, name)
       select owner_id, name from private.identity_links, unnest(array['Comida', 'Casa']) name where subject = $1
       returning id`,
      [subject],
    )
    const [food, home] = rows.map(({ id }) => id)
    const split = (categoryId: CategoryId, minor: bigint, unit: UnitCode = 'CLP') => ({
      categoryId,
      amount: money(unit, minor),
    })
    const classify = (...splits: ReturnType<typeof split>[]) =>
      ledger.classify({ idempotency: manual(), entryId, splits })

    expect(await classify(split(food, 999n))).toEqual(code('split_mismatch'))
    expect(await classify(split(food, 1_000n, 'USD'))).toEqual(code('unit_mismatch'))
    expect(await classify(split(randomUUID() as CategoryId, 1_000n))).toEqual(code('not_found'))
    unwrap(await classify(split(food, 1_000n)))
    unwrap(await classify(split(food, 300n), split(home, 700n)))
    unwrap(await classify())

    const history = await db.admin.query(
      `select c.version::int, coalesce(sum(s.amount), 0)::text as total, count(s.category_id)::int as parts
       from public.classifications c left join public.classification_splits s on s.classification_id = c.id
       where c.entry_id = $1 group by c.version order by c.version`,
      [entryId],
    )
    expect(history.rows).toEqual([
      { version: 1, total: '1000', parts: 1 },
      { version: 2, total: '1000', parts: 2 },
      { version: 3, total: '0', parts: 0 },
    ])
    expect(unwrap(await ledger.entry(entryId))).toEqual(original)
  })

  it('no clasifica aperturas ni transferencias', async () => {
    const { accountId, openingEntryId } = unwrap(await ledger.openAccount(unwrap(buildOpening(savings(500n), 'CLP'))))
    const bank = await openAccount(ledger, 'checking', 'CLP')
    const moved = money('CLP', 100n)
    const moving = unwrap(await post(ledger, transfer('own_transfer', [accountId, moved], [bank, moved])))
    for (const entryId of [openingEntryId as EntryId, moving.entryId]) {
      expect(await ledger.classify({ idempotency: manual(), entryId, splits: [] })).toEqual(code('invalid_input'))
    }
  })
})

describe('entradas que no pasaron por los contratos', () => {
  let request: Record<string, unknown>
  beforeEach(async () => {
    const id = await openAccount(ledger, 'checking', 'CLP')
    request = unwrap(await prepare(ledger, clpSingle('expense', id, 100n)))
  })

  it.each<[string, (path: string) => [string, unknown], string]>([
    ['importe numérico', () => ['draft.intent.amount.minor', 100], 'invalid_input'],
    ['importe con decimales', () => ['draft.intent.amount.minor', '100.0'], 'invalid_input'],
    ['importe negativo', () => ['draft.intent.amount.minor', '-100'], 'invalid_input'],
    ['importe fuera de rango', () => ['draft.intent.amount.minor', '9223372036854775808'], 'out_of_range'],
    ['mínimo de bigint', () => ['draft.intent.amount.minor', '-9223372036854775808'], 'out_of_range'],
    ['escala ajena a la unidad', () => ['draft.intent.amount.scale', 2], 'invalid_input'],
    ['unidad desconocida', () => ['draft.intent.amount.unit', 'XXX'], 'invalid_input'],
    ['partida con importe numérico', () => ['draft.postings.0.amount.minor', -100], 'invalid_input'],
    ['fecha inexistente', () => ['draft.occurredOn', '2026-02-30'], 'invalid_input'],
    ['fecha contable inexistente', () => ['draft.postedOn', '2026-02-30'], 'invalid_input'],
    ['fecha ambigua', () => ['draft.occurredOn', '01/02/2026'], 'invalid_input'],
    ['descripción vacía', () => ['draft.description', '   '], 'invalid_input'],
    ['año cero', () => ['draft.occurredOn', '0000-01-01'], 'invalid_input'],
    ['año cero en la fecha contable', () => ['draft.postedOn', '0000-01-01'], 'invalid_input'],
    ['descripción con un espacio invisible al inicio', () => ['draft.description', '\ufeffCompra'], 'invalid_input'],
    ['descripción con un espacio duro al final', () => ['draft.description', 'Compra\u00a0'], 'invalid_input'],
    ['descripción enorme', () => ['draft.description', 'a'.repeat(121)], 'invalid_input'],
    ['tipo reservado', () => ['draft.kind', 'reversal'], 'invalid_input'],
    ['intención reservada', () => ['draft.intent.type', 'opening'], 'invalid_input'],
    ['tipo distinto de la intención', () => ['draft.kind', 'income'], 'invalid_input'],
    ['sin intención', () => ['draft.intent', null], 'invalid_input'],
    ['campo extra en la intención', () => ['draft.intent.approved', true], 'invalid_input'],
    ['rol inexistente', () => ['draft.postings.1.account.role', 'ingresos'], 'invalid_input'],
    ['identificador con SQL', () => ['draft.intent.accountId', `'; drop table public.postings; --`], 'invalid_input'],
    ['demasiadas cotizaciones', () => ['draft.intent.fxQuotes', Array(5).fill(quote('USD', '900'))], 'invalid_input'],
    ['clave desconocida', () => ['draft.balance', '1'], 'invalid_input'],
    ['sin partidas', () => ['draft.postings', []], 'invalid_input'],
    ['versión como texto', () => ['basis.positions.0.version', '0'], 'invalid_input'],
    ['sin idempotencia', () => ['idempotency', null], 'invalid_input'],
    ['referencia vacía', () => ['idempotency.reference', ''], 'invalid_input'],
    ['archivo sin conexión', () => ['idempotency.source', 'file'], 'invalid_input'],
    ['solicitud nula', () => ['', null], 'invalid_input'],
  ])('%s', async (_, change, expected) => {
    const [path, value] = change('')
    const broken = structuredClone(request)
    if (path !== '') {
      const keys = path.split('.')
      const last = keys.pop() as string
      const parent = keys.reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, broken)
      parent[last] = value
    }
    const before = await ledgerSize()
    const { error } = await db.rpc(user(subject)).rpc('post_journal_entry', { request: path === '' ? value : broken })
    expect(error?.message).toBe(expected)
    expect(await ledgerSize()).toBe(before)
  })

  // La huella se calcula sobre el texto recibido: otra forma de escribir lo mismo no se podría verificar después.
  it('identificadores en mayúsculas, ni reversiones en el año cero', async () => {
    const { entryId } = unwrap(await ledger.post(request as never))
    const reversal = { idempotency: manual(), entryId, reversedOn: DAY, reason: 'Error' }
    for (const change of [{ entryId: entryId.toUpperCase() }, { reversedOn: '0000-01-01' }]) {
      const { error } = await db
        .rpc(user(subject))
        .rpc('reverse_journal_entry', { request: { ...reversal, ...change } })
      expect(error?.message).toBe('invalid_input')
    }
    unwrap(await ledger.reverse(reversal))
  })
})

describe('última defensa de la base', () => {
  let entryId: EntryId
  beforeEach(async () => {
    const bank = await openAccount(ledger, 'checking', 'CLP')
    entryId = unwrap(await post(ledger, clpSingle('expense', bank, 15_990n))).entryId
  })
  afterEach(() => db.admin.query('rollback'))

  it('ni el administrador puede modificar o borrar el historial', async () => {
    for (const table of ['public.journal_entries', 'public.postings', 'private.commands', 'public.audit_events']) {
      for (const statement of [`delete from ${table}`, `update ${table} set id = id`, `truncate ${table} cascade`]) {
        await expect(db.admin.query(statement)).rejects.toThrow(/inmutable/)
      }
    }
  })

  it('un asiento descuadrado o ampliado no se puede confirmar', async () => {
    const add = (values: string) =>
      db.admin.query(
        `insert into public.postings (entry_id, position, owner_id, account_id, unit, amount, book_amount)
         select p.entry_id, v.position, p.owner_id, p.account_id, p.unit, v.amount, v.amount
         from public.postings p, (values ${values}) v (position, amount) where p.entry_id = $1 and p.position = 1`,
        [entryId],
      )
    for (const values of ['(3, 1)', '(3, 1), (4, -1)']) {
      await db.admin.query('begin')
      await add(values)
      await expect(db.admin.query('commit')).rejects.toThrow('unbalanced')
    }
    expect(unwrap(await ledger.entry(entryId)).postings).toHaveLength(2)
  })
})
