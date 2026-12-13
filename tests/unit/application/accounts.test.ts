import { describe, expect, it, vi } from 'vitest'
import { closeAccount, openAccount, recordOpening } from '@/application/accounts'
import {
  type AccountDetail,
  type FxQuote,
  fail,
  money,
  type OpenAccount,
  type OpenAccountRequest,
  ok,
  type QuoteBasis,
  type RecordOpeningRequest,
  type UnitCode,
} from '@/contracts'
import { validateOpeningRequest } from '@/domain/ledger'
import { idOf, quote } from '../domain/support'

const now = () => new Date('2026-01-20T15:00:00Z')
const official: FxQuote = { ...quote('USD', '910'), source: 'official', provider: 'bcch_fx', reference: 'Sintética' }
const uf = quote('CLF', '40000')
const command = (unit: UnitCode, opening: bigint | null, extra: Partial<OpenAccount> = {}): OpenAccount => ({
  idempotency: { source: 'manual', connectionId: null, reference: 'alta' },
  name: 'Cuenta sintética',
  institution: null,
  productKind: 'checking',
  unit,
  openedOn: '2026-01-15',
  openingBalance: opening === null ? null : money(unit, opening),
  fxQuotes: [],
  ...extra,
})

const portsWith = (officialQuotes: FxQuote[], detail?: AccountDetail) => {
  const opened = ok({ outcome: 'created' as const, accountId: idOf('bank'), openingEntryId: null })
  const basis: QuoteBasis = { bookUnit: 'CLP', officialQuotes }
  return {
    reader: {
      quoteBasis: vi.fn(async () => ok(basis)),
      account: vi.fn(async () => (detail === undefined ? fail('not_found') : ok(detail))),
    },
    ledger: {
      openAccount: vi.fn(async (_: OpenAccountRequest) => opened),
      recordOpening: vi.fn(async (_: RecordOpeningRequest) => opened),
      closeAccount: vi.fn(async () => ok({ outcome: 'created' as const, accountId: idOf('bank') })),
    },
  }
}
const sentBy = (ports: ReturnType<typeof portsWith>) => {
  const request = ports.ledger.openAccount.mock.calls[0]?.[0]
  if (request === undefined) throw new Error('no se envió la apertura')
  return request
}

describe('abrir una cuenta', () => {
  it('saldo desconocido y saldo cero son respuestas distintas, y ninguna genera asiento', async () => {
    for (const [balance, openingKnown] of [
      [null, false],
      [0n, true],
    ] as const) {
      const ports = portsWith([])
      expect(await openAccount(command('CLP', balance), ports, now)).toMatchObject({ ok: true })
      expect(sentBy(ports)).toMatchObject({ opening: null, openingKnown })
    }
  })

  it('un saldo en dólares usa la publicación de la fecha de apertura', async () => {
    const ports = portsWith([official, uf])
    expect(await openAccount(command('USD', 10_000n), ports, now)).toMatchObject({ ok: true })
    expect(ports.reader.quoteBasis).toHaveBeenCalledWith({ quotesOn: '2026-01-15' })
    const request = sentBy(ports)
    expect(request.opening?.postings[0]).toMatchObject({ bookAmount: money('CLP', 91_000n), fx: official })
    expect(validateOpeningRequest(request, 'CLP', [official])).toMatchObject({ ok: true })
  })

  it('una deuda en UF abre con saldo acreedor', async () => {
    const ports = portsWith([uf])
    await openAccount(command('CLF', 1_000_000n, { productKind: 'mortgage' }), ports, now)
    expect(sentBy(ports).opening?.postings[0]?.bookAmount).toEqual(money('CLP', -4_000_000n))
  })

  it('respeta el orden aprobado entre la tasa aportada y la oficial', async () => {
    const own = quote('USD', '890')
    for (const [declared, expected] of [
      [{ ...own, reference: 'Comprobante sintético' }, '890'],
      [own, '910'],
      [{ ...own, source: 'manual' as const }, '910'],
    ] as const) {
      const ports = portsWith([official])
      await openAccount(command('USD', 100n, { fxQuotes: [declared] }), ports, now)
      expect(sentBy(ports).opening?.postings[0]?.fx?.rate).toBe(expected)
    }
  })

  it('sin cotización válida lo informa y no crea la cuenta', async () => {
    const ports = portsWith([])
    for (const unit of ['USD', 'CLF'] as const) {
      expect(await openAccount(command(unit, 100n), ports, now)).toMatchObject({ error: { code: 'fx_quote_missing' } })
    }
    expect(ports.ledger.openAccount).not.toHaveBeenCalled()
    expect(await openAccount(command('USD', null), ports, now)).toMatchObject({ ok: true })
  })

  it('una fecha futura no abre una cuenta, y el día se cuenta en Santiago', async () => {
    const ports = portsWith([])
    // 02:30 UTC del 21 todavía es día 20 en Santiago.
    const night = () => new Date('2026-01-21T02:30:00Z')
    const on = (openedOn: string) => openAccount(command('CLP', 1n, { openedOn }), ports, night)
    expect(await on('2026-01-21')).toEqual(fail('invalid_input', 'future_date'))
    expect(await on('2026-01-20')).toMatchObject({ ok: true })
  })

  it('un propietario o un dato mal formado no llega a ningún puerto', async () => {
    const ports = portsWith([])
    expect(await openAccount({ ...command('CLP', 1n), ownerId: 'x' } as never, ports, now)).toEqual(
      fail('invalid_input'),
    )
    expect(ports.reader.quoteBasis).not.toHaveBeenCalled()
  })
})

describe('apertura posterior', () => {
  const unknown = { state: 'unknown' as const, reasons: ['opening_unknown' as const] }
  const detail: AccountDetail = {
    account: {
      id: idOf('dollars'),
      name: 'Dólares',
      institution: null,
      productKind: 'checking',
      unit: 'USD',
      balance: unknown,
      baseBalance: unknown,
      baseQuote: null,
      status: 'open',
      lastPostedOn: null,
    },
    openedOn: '2026-01-15',
    closedOn: null,
    openingKnown: false,
  }
  const opening = (minor: bigint, unit: UnitCode = 'USD') => ({
    idempotency: { source: 'manual' as const, connectionId: null, reference: 'apertura' },
    accountId: idOf('dollars'),
    openingBalance: money(unit, minor),
    fxQuotes: [],
  })

  it('genera el asiento que habría tenido la cuenta, a su fecha de apertura', async () => {
    const ports = portsWith([official], detail)
    expect(await recordOpening(opening(10_000n), ports)).toMatchObject({ ok: true })
    expect(ports.reader.quoteBasis).toHaveBeenCalledWith({ quotesOn: '2026-01-15' })
    const direct = portsWith([official])
    await openAccount(command('USD', 10_000n), direct, now)
    const expected = sentBy(direct).opening
    const sent = ports.ledger.recordOpening.mock.calls[0]?.[0].opening
    expect(sent?.postings[0]?.account).toEqual({ kind: 'account', id: idOf('dollars') })
    expect({ ...sent, postings: sent?.postings.map((p) => ({ ...p, account: null })) }).toEqual({
      ...expected,
      postings: expected?.postings.map((p) => ({ ...p, account: null })),
    })
  })

  it('cero se declara sin asiento', async () => {
    const ports = portsWith([], detail)
    await recordOpening(opening(0n), ports)
    expect(ports.ledger.recordOpening).toHaveBeenCalledWith({
      idempotency: opening(0n).idempotency,
      accountId: idOf('dollars'),
      opening: null,
    })
  })

  it('una repetición llega a la base aunque la cuenta ya figure abierta', async () => {
    const ports = portsWith([official], { ...detail, openingKnown: true })
    expect(await recordOpening(opening(10_000n), ports)).toMatchObject({ ok: true })
  })

  it('rechaza otra unidad, una cuenta ajena y una cotización ausente sin escribir', async () => {
    const ports = portsWith([], detail)
    expect(await recordOpening(opening(1n, 'CLP'), ports)).toMatchObject({ error: { code: 'unit_mismatch' } })
    expect(await recordOpening(opening(1n), ports)).toMatchObject({ error: { code: 'fx_quote_missing' } })
    expect(await recordOpening(opening(1n), portsWith([]))).toEqual(fail('not_found'))
    expect(ports.ledger.recordOpening).not.toHaveBeenCalled()
  })
})

it('cerrar delega las comprobaciones de saldo y rechaza una fecha futura', async () => {
  const ports = portsWith([])
  const request = { idempotency: command('CLP', null).idempotency, accountId: idOf('bank'), closedOn: '2026-01-20' }
  expect(await closeAccount(request, ports, now)).toMatchObject({ ok: true })
  expect(await closeAccount({ ...request, closedOn: '2026-01-21' }, ports, now)).toEqual(
    fail('invalid_input', 'future_date'),
  )
  expect(ports.ledger.closeAccount).toHaveBeenCalledTimes(1)
  const ledger = { closeAccount: async () => fail('balance_not_zero') }
  expect(await closeAccount(request, { ledger }, now)).toEqual(fail('balance_not_zero'))
})
