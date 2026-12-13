import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  type AccountPosition,
  type FxQuote,
  JournalDraftSchema,
  type JournalEntry,
  LEDGER_RPC,
  money,
  type OpenAccount,
  type OperationBasis,
  OperationBasisSchema,
} from '@/contracts'
import {
  balancesOf,
  buildOpening,
  buildOperation,
  buildReversal,
  classify,
  type OperationContext,
  operationContext,
  validateDraftStructure as validateDraft,
} from '@/domain/ledger'
import { VALID_DRAFTS } from '../../cases/journal'
import { REVERSALS } from '../../cases/reversal'
import {
  ACCOUNTS,
  bookOf,
  codeOf,
  confirm,
  contextOf,
  entryId,
  expectOk,
  idOf,
  keyOf,
  quote,
  realizedOf,
  refund,
  refundOf,
  single,
  systemOf,
  transfer,
  unitOf,
} from './support'

const build = (operation: Parameters<typeof buildOperation>[0], context: OperationContext) =>
  expectOk(
    buildOperation(operation, {
      ...context,
      officialQuotes: operation.fxQuotes.filter((q) => q.source === 'official'),
    }),
  )
const usd = (quantity: bigint, cost: bigint) => ({ quantity, cost })

describe('operaciones: reproducen los casos compartidos', () => {
  const at = (rate: string) => [quote('USD', rate)]
  it.each<[keyof typeof VALID_DRAFTS, Parameters<typeof buildOperation>]>([
    ['compra con débito', [single('expense', 'bank', 15_990n), contextOf()]],
    ['compra con tarjeta', [single('expense', 'card', 15_990n), contextOf()]],
    [
      'pago de tarjeta, sin repetir el gasto',
      [transfer('debt_payment', ['bank', 100_000n], ['card', 100_000n]), contextOf()],
    ],
    [
      'transferencia propia con comisión',
      [transfer('own_transfer', ['bank', 50_000n], ['savings', 50_000n], [], 300n), contextOf()],
    ],
    ['compra en dólares', [single('expense', 'dollars', 1_005n, at('950.10')), contextOf()]],
    ['empate de redondeo', [single('expense', 'dollars', 100n, at('950.50')), contextOf()]],
    [
      'pago de hipoteca en UF',
      [transfer('debt_payment', ['bank', 481_485n], ['mortgage', 123_456n], [quote('CLF', '39000.55')]), contextOf()],
    ],
    [
      'ganancia de cambio realizada al vender dólares',
      [
        transfer('own_transfer', ['dollars', 10_000n], ['bank', 95_000n], at('950')),
        contextOf({ dollars: usd(10_000n, 90_000n) }),
      ],
    ],
    [
      'pérdida de cambio realizada al gastar dólares',
      [single('expense', 'dollars', 1_000n, at('850')), contextOf({ dollars: usd(1_000n, 9_000n) })],
    ],
    [
      'transferencia entre dos monedas extranjeras',
      [
        transfer('own_transfer', ['dollars', 10_000n], ['euros', 9_200n], [...at('950'), quote('EUR', '1030')]),
        contextOf({ dollars: usd(10_000n, 95_000n) }),
      ],
    ],
    [
      'importe mayor que el entero seguro de JavaScript',
      [single('income', 'bank', 9_007_199_254_740_993n), contextOf()],
    ],
  ])('%s', (name, [operation, context]) => {
    expect(build(operation, context)).toMatchObject({ draft: VALID_DRAFTS[name], unmeasuredFx: [] })
  })
})

describe('costo por promedio ponderado', () => {
  it('usa el promedio de varias compras, no la primera ni la última', () => {
    // 100 USD a 900 y 300 USD a 980: promedio 960. Se gastan 200 a 1.000.
    const { draft } = build(
      single('expense', 'dollars', 20_000n, [quote('USD', '1000')]),
      contextOf({ dollars: usd(40_000n, 384_000n) }),
    )
    expect(systemOf(draft.postings, 'expense')).toBe(200_000n)
    expect(bookOf(draft.postings, 'dollars')).toBe(-192_000n)
    expect(realizedOf(draft.postings)).toBe(8_000n)
  })

  it('una entrada no realiza diferencias', () => {
    const { draft } = build(
      single('income', 'dollars', 1_000n, [quote('USD', '1000')]),
      contextOf({ dollars: usd(1_000n, 9_000n) }),
    )
    expect(draft.postings).toHaveLength(2)
  })

  it('al sobregirar sale todo el costo y solo el excedente entra a la tasa del día', () => {
    const { draft } = build(
      single('expense', 'dollars', 1_500n, [quote('USD', '950')]),
      contextOf({ dollars: usd(1_000n, 9_000n) }),
    )
    // Quedan −5 USD a 950.
    expect(9_000n + bookOf(draft.postings, 'dollars')).toBe(-4_750n)
    expect(realizedOf(draft.postings)).toBe(500n)
  })

  it('pagar una deuda en UF separa el reajuste realizado del cambio y el gasto', () => {
    const { draft } = build(
      transfer('debt_payment', ['bank', 390_000n], ['mortgage', 100_000n], [quote('CLF', '39000')]),
      contextOf({ mortgage: { quantity: -1_000_000n, cost: -3_800_000n } }),
    )
    expect(bookOf(draft.postings, 'mortgage')).toBe(380_000n)
    expect(systemOf(draft.postings, 'uf_loss')).toBe(10_000n)
    expect(systemOf(draft.postings, 'fx_loss')).toBe(0n)
    expect(systemOf(draft.postings, 'expense')).toBe(0n)
  })

  it('pagar una deuda en dólares con dólares realiza ambos lados por separado', () => {
    const { draft } = build(
      transfer('debt_payment', ['dollars', 100n], ['dollarCard', 100n], [quote('USD', '950')]),
      contextOf({ dollars: usd(1_000n, 9_000n), dollarCard: usd(-1_000n, -9_300n) }),
    )
    expect(bookOf(draft.postings, 'dollars')).toBe(-900n)
    expect(bookOf(draft.postings, 'dollarCard')).toBe(930n)
    expect(systemOf(draft.postings, 'fx_gain')).toBe(-50n)
    expect(systemOf(draft.postings, 'fx_loss')).toBe(20n)
  })

  it('con la apertura desconocida informa que no pudo medir la diferencia, sin darla por cero', () => {
    const context = contextOf({ dollars: null })
    const fx = [quote('USD', '950')]
    expect(build(single('expense', 'dollars', 100n, fx), context).unmeasuredFx).toEqual([idOf('dollars')])
    expect(build(single('income', 'dollars', 100n, fx), context).unmeasuredFx).toEqual([idOf('dollars')])
  })
})

const dollarTransfer = (amount: bigint, fxQuotes: FxQuote[] = [], fee = 0n) =>
  transfer('own_transfer', ['dollars', amount], ['dollarSavings', amount], fxQuotes, fee)

describe('transferencias propias en la misma moneda extranjera', () => {
  it('trasladan el costo histórico sin necesitar una cotización', () => {
    const { draft } = build(dollarTransfer(4_000n), contextOf({ dollars: usd(10_000n, 90_000n) }))
    expect(draft.postings).toHaveLength(2)
    expect(bookOf(draft.postings, 'dollars')).toBe(-36_000n)
    expect(bookOf(draft.postings, 'dollarSavings')).toBe(36_000n)
    expect(draft.postings[0]).toMatchObject({ fx: null, valuation: 'carryover' })
  })

  it('ignoran la tasa de mercado: transferir no es vender', () => {
    const { draft } = build(
      dollarTransfer(4_000n, [quote('USD', '950')]),
      contextOf({ dollars: usd(10_000n, 90_000n) }),
    )
    expect(realizedOf(draft.postings)).toBe(0n)
    expect(bookOf(draft.postings, 'dollarSavings')).toBe(36_000n)
  })

  it('solo la comisión realiza una diferencia, porque usa el saldo', () => {
    const { draft } = build(
      dollarTransfer(4_000n, [quote('USD', '950')], 200n),
      contextOf({ dollars: usd(10_000n, 90_000n) }),
    )
    expect(systemOf(draft.postings, 'fees')).toBe(1_900n)
    expect(realizedOf(draft.postings)).toBe(100n)
    expect(bookOf(draft.postings, 'dollars')).toBe(-37_800n)
  })

  it('cualquier saldo que alcance se traslada sin realizar nada y sin dejar costo al vaciarse', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        fc.bigInt({ min: 1n, max: 2_000n }),
        fc.bigInt({ min: 1n, max: 100n }),
        (quantity, rate, percent) => {
          const cost = quantity * rate
          const moved = percent === 100n ? quantity : (quantity * percent) / 100n || 1n
          const { draft } = build(dollarTransfer(moved), contextOf({ dollars: usd(quantity, cost) }))
          const out = bookOf(draft.postings, 'dollars')
          expect(realizedOf(draft.postings)).toBe(0n)
          expect(out + bookOf(draft.postings, 'dollarSavings')).toBe(0n)
          expect(out).toBe(-moved * rate)
          if (moved === quantity) expect(cost + out).toBe(0n)
        },
      ),
    )
  })

  it('piden una cotización solo si el saldo no alcanza o su costo es desconocido', () => {
    const fx = [quote('USD', '950')]
    expect(codeOf(buildOperation(dollarTransfer(4_000n, fx), contextOf({ dollars: null })))).toBe('review_required')
    for (const position of [usd(0n, 0n), usd(1_000n, 9_000n)]) {
      expect(codeOf(buildOperation(dollarTransfer(4_000n), contextOf({ dollars: position })))).toBe('review_required')
      const { draft } = build(dollarTransfer(4_000n, fx), contextOf({ dollars: position }))
      expect(realizedOf(draft.postings)).toBe(0n)
    }
  })
})

describe('transferencias sobre saldos negativos', () => {
  it('enviar más de lo que hay traslada el costo existente y el excedente a la tasa del día', () => {
    const { draft } = build(dollarTransfer(4_000n, [quote('USD', '950')]), contextOf({ dollars: usd(1_000n, 9_000n) }))
    expect(bookOf(draft.postings, 'dollarSavings')).toBe(9_000n + 28_500n)
    expect(9_000n + bookOf(draft.postings, 'dollars')).toBe(-28_500n)
    expect(realizedOf(draft.postings)).toBe(0n)
  })

  it('cubrir un sobregiro del destino realiza la diferencia de ese sobregiro y no deja costo en un saldo vacío', () => {
    const { draft } = build(
      dollarTransfer(1_000n),
      contextOf({ dollars: usd(1_000n, 9_000n), dollarSavings: usd(-1_000n, -9_500n) }),
    )
    expect(bookOf(draft.postings, 'dollars')).toBe(-9_000n)
    expect(bookOf(draft.postings, 'dollarSavings')).toBe(9_500n)
    expect(realizedOf(draft.postings)).toBe(500n)
  })
})

describe('comisiones', () => {
  it('el redondeo conjunto queda en la comisión y no aparece como diferencia de cambio', () => {
    // 0,01 USD y 0,01 USD a 950,50: 10 + 10 por separado, 19 en conjunto.
    const { draft } = build(
      transfer('own_transfer', ['dollars', 1n], ['bank', 10n], [quote('USD', '950.50')], 1n),
      contextOf(),
    )
    expect(bookOf(draft.postings, 'dollars')).toBe(-19n)
    expect(systemOf(draft.postings, 'fees')).toBe(9n)
    expect(realizedOf(draft.postings)).toBe(0n)
  })

  it('debe declararse: una transferencia que no calza no se ajusta sola', () => {
    const short = transfer('own_transfer', ['bank', 50_300n], ['savings', 50_000n])
    expect(codeOf(buildOperation(short, contextOf()))).toBe('unbalanced')
  })
})

describe('devoluciones', () => {
  const buy = (spent: bigint, rate: string) =>
    confirm(build(single('expense', 'dollars', spent, [quote('USD', rate)]), contextOf()).draft)

  it('una devolución total a otra tasa deja el gasto en cero y separa la diferencia', () => {
    const entry = buy(1_000n, '900')
    const { draft } = build(
      refund('dollars', 1_000n, entry.id, [quote('USD', '950')]),
      contextOf({}, { refundOf: refundOf(entry) }),
    )
    expect(systemOf(draft.postings, 'expense')).toBe(-9_000n)
    expect(realizedOf(draft.postings)).toBe(500n)
    expect(draft.relatedEntryId).toBe(entry.id)
  })

  it('en la tarjeta con que se compró, la diferencia neta es cero', () => {
    const entry = buy(1_000n, '900')
    const { draft } = build(
      refund('dollars', 1_000n, entry.id, [quote('USD', '950')]),
      contextOf({ dollars: usd(-1_000n, -9_000n) }, { refundOf: refundOf(entry) }),
    )
    expect(bookOf(draft.postings, 'dollars')).toBe(9_000n)
    expect(realizedOf(draft.postings)).toBe(0n)
  })

  it('varias devoluciones parciales suman exactamente el gasto original', () => {
    const parts = fc.array(fc.bigInt({ min: 1n, max: 10n ** 6n }), { minLength: 1, maxLength: 8 })
    const rate = fc.integer({ min: 1, max: 99_999 }).map((n) => `${900 + (n % 100)}.${n.toString().padStart(5, '0')}`)
    fc.assert(
      fc.property(parts, rate, rate, (amounts, bought, returned) => {
        const entry = buy(
          amounts.reduce((a, b) => a + b, 0n),
          bought,
        )
        let [refunded, credited] = [0n, 0n]
        for (const amount of amounts) {
          const { draft } = build(
            refund('dollars', amount, entry.id, [quote('USD', returned)]),
            contextOf({}, { refundOf: refundOf(entry, refunded, credited) }),
          )
          refunded += amount
          credited -= systemOf(draft.postings, 'expense')
        }
        expect(credited).toBe(systemOf(entry.postings, 'expense'))
      }),
    )
  })

  it('en otra moneda reduce la porción histórica y separa la diferencia realizada', () => {
    const entry = buy(1_000n, '900')
    const { draft } = build(
      refund('bank', 8_000n, entry.id, [], money('USD', 1_000n)),
      contextOf({}, { refundOf: refundOf(entry) }),
    )
    expect(systemOf(draft.postings, 'expense')).toBe(-9_000n)
    expect(realizedOf(draft.postings)).toBe(-1_000n)
  })

  it('revertir una devolución intermedia no rompe el total de las siguientes', () => {
    // Gasto de 10 CLP por 0,03 USD. Se devuelven 0,01 y 0,01 (3 y 4 CLP), se revierte la primera y se devuelven 0,02.
    const entry = buy(3n, '333.4')
    expect(systemOf(entry.postings, 'expense')).toBe(10n)
    const { draft } = build(
      refund('dollars', 2n, entry.id, [quote('USD', '333.4')]),
      contextOf({}, { refundOf: refundOf(entry, 1n, 4n) }),
    )
    expect(systemOf(draft.postings, 'expense')).toBe(-6n)
  })

  it('declara lo ya devuelto para que la base detecte otra devolución simultánea', () => {
    const entry = buy(1_000n, '900')
    const related = refundOf(entry, 400n, 3_600n)
    const built = build(refund('dollars', 600n, entry.id, [quote('USD', '900')]), contextOf({}, { refundOf: related }))
    expect(built.basis).toEqual({
      positions: [{ accountId: idOf('dollars'), version: 1 }],
      refunded: related?.refunded,
    })
  })

  it('rechaza devolver de más, sin el gasto original o sobre uno revertido', () => {
    const entry = confirm(build(single('expense', 'bank', 1_000n), contextOf()).draft)
    const attemptRefund = (amount: bigint, related: OperationContext['refundOf']) =>
      codeOf(buildOperation(refund('bank', amount, entry.id), contextOf({}, { refundOf: related })))
    expect(attemptRefund(1_000n, refundOf(entry))).toBe('ok')
    expect(attemptRefund(399n, refundOf(entry, 601n, 601n))).toBe('ok')
    expect(attemptRefund(400n, refundOf(entry, 601n, 601n))).toBe('invalid_input')
    expect(attemptRefund(400n, refundOf(entry, 0n, 0n, 601n))).toBe('review_required')
    expect(attemptRefund(1_000n, null)).toBe('not_found')
    expect(attemptRefund(1_000n, refundOf({ ...entry, id: entryId(9) }))).toBe('not_found')
    expect(attemptRefund(1_000n, refundOf({ ...entry, reversedBy: entryId(2) }))).toBe('invalid_input')
  })

  it('limita la cantidad devuelta aunque el gasto valga menos de una unidad contable', () => {
    const entry = buy(3n, '0.5')
    const giveBack = (amount: bigint) =>
      codeOf(
        buildOperation(
          refund('dollars', amount, entry.id, [quote('USD', '0.5')]),
          contextOf({}, { refundOf: refundOf(entry) }),
        ),
      )
    expect(systemOf(entry.postings, 'expense')).toBe(0n)
    expect(giveBack(3n)).toBe('ok')
    expect(giveBack(4n)).toBe('invalid_input')
  })

  it('en otra moneda limita la porción original, no el importe liquidado', () => {
    const entry = buy(1_000n, '900')
    const other = (portion: bigint) =>
      codeOf(
        buildOperation(
          refund('bank', 6_000n, entry.id, [], money('USD', portion)),
          contextOf({}, { refundOf: refundOf(entry, 500n, 4_500n) }),
        ),
      )
    expect(other(500n)).toBe('ok')
    expect(other(501n)).toBe('invalid_input')
  })
})

describe('rechazos', () => {
  const closed = (): OperationContext => {
    const context = contextOf()
    const bank = context.accounts.get(idOf('bank'))
    if (bank === undefined) throw new Error('falta la cuenta')
    return { ...context, accounts: new Map([...context.accounts, [idOf('bank'), { ...bank, status: 'closed' }]]) }
  }
  const fx = quote('USD', '950')

  it.each<[string, string, Parameters<typeof buildOperation>]>([
    ['una cuenta cerrada', 'account_closed', [single('expense', 'bank', 1n), closed()]],
    ['una cuenta inexistente', 'not_found', [single('expense', 'bank', 1n), { ...contextOf(), accounts: new Map() }]],
    ['otra moneda sin cotización', 'review_required', [single('expense', 'dollars', 1n), contextOf()]],
    [
      'una cotización invertida',
      'review_required',
      [single('expense', 'dollars', 1n, [{ ...fx, base: 'CLP', quote: 'USD' }]), contextOf()],
    ],
    ['dos cotizaciones para lo mismo', 'invalid_input', [single('expense', 'dollars', 1n, [fx, fx]), contextOf()]],
    [
      'una moneda distinta a la de la cuenta',
      'unit_mismatch',
      [{ ...single('expense', 'bank', 1n), amount: money('USD', 1n) } as never, contextOf()],
    ],
    [
      'una comisión en otra moneda',
      'unit_mismatch',
      [{ ...transfer('own_transfer', ['bank', 1n], ['savings', 1n]), fee: money('USD', 1n) } as never, contextOf()],
    ],
    ['la misma cuenta', 'invalid_input', [transfer('own_transfer', ['bank', 1n], ['bank', 1n]), contextOf()]],
    [
      'transferencia propia a una deuda',
      'invalid_input',
      [transfer('own_transfer', ['bank', 1n], ['card', 1n]), contextOf()],
    ],
    [
      'pago a una cuenta que no es deuda',
      'invalid_input',
      [transfer('debt_payment', ['bank', 1n], ['savings', 1n]), contextOf()],
    ],
    ['un valor fuera de rango', 'out_of_range', [single('expense', 'dollars', 2n ** 63n - 1n, [fx]), contextOf()]],
  ])('%s', (_, code, [operation, context]) => {
    expect(codeOf(buildOperation(operation, context))).toBe(code)
  })
})

describe('apertura', () => {
  const open = (extra: Partial<OpenAccount>): OpenAccount => ({
    idempotency: { source: 'manual', connectionId: null, reference: 'apertura' },
    name: 'Cuenta sintética',
    institution: null,
    productKind: 'checking',
    unit: 'CLP',
    openedOn: '2026-01-15',
    openingBalance: null,
    fxQuotes: [],
    ...extra,
  })
  const minors = (command: OpenAccount) => {
    const request = expectOk(
      buildOpening(
        command,
        'CLP',
        command.fxQuotes.filter((q) => q.source === 'official'),
      ),
    )
    expect(LEDGER_RPC.open_account.request.parse(request)).toEqual(request)
    return {
      known: request.openingKnown,
      book: request.opening?.postings.map((posting) => BigInt(posting.bookAmount.minor)) ?? null,
    }
  }

  it.each<[string, Partial<OpenAccount>, { known: boolean; book: bigint[] | null }]>([
    ['un activo es débito', { openingBalance: money('CLP', 1_000n) }, { known: true, book: [1_000n, -1_000n] }],
    [
      'un activo sobregirado es crédito',
      { openingBalance: money('CLP', -1_000n) },
      { known: true, book: [-1_000n, 1_000n] },
    ],
    [
      'una deuda es crédito',
      { productKind: 'credit_card', openingBalance: money('CLP', 1_000n) },
      { known: true, book: [-1_000n, 1_000n] },
    ],
    [
      'una deuda en UF usa su cotización',
      {
        productKind: 'mortgage',
        unit: 'CLF',
        openingBalance: money('CLF', 10_000_000n),
        fxQuotes: [quote('CLF', '39000.55')],
      },
      { known: true, book: [-39_000_550n, 39_000_550n] },
    ],
    ['cero es conocido y no genera asiento', { openingBalance: money('CLP', 0n) }, { known: true, book: null }],
    ['desconocido no es cero', {}, { known: false, book: null }],
  ])('%s', (_, command, expected) => {
    expect(minors(open(command))).toEqual(expected)
  })

  it('en otra moneda exige cotización', () => {
    expect(codeOf(buildOpening(open({ unit: 'USD', openingBalance: money('USD', 1n) }), 'CLP'))).toBe('review_required')
  })
})

describe('reversión', () => {
  const request = { reversedOn: '2026-02-01', reason: 'Registro duplicado' }

  it.each(Object.entries(REVERSALS))('caso compartido: %s', (_, { steps, target, expected }) => {
    let entries: JournalEntry[] = []
    const reverse = (index: number) => {
      const entry = entries[index]
      if (entry === undefined) throw new Error('paso inexistente')
      const active = entries.some((e) => e.kind === 'refund' && e.reversedBy === null && e.relatedEntryId === entry.id)
      const { accounts } = contextOf(
        Object.fromEntries([...expectOk(balancesOf(entries, 'CLP')).accounts].map(([id, p]) => [keyOf(id), p])),
      )
      return buildReversal(entry, request, { accounts, hasActiveRefunds: active })
    }
    for (const step of steps) {
      const id = entryId(entries.length + 1)
      if ('post' in step) {
        const relatedEntryId = step.refunds === undefined ? null : entryId(step.refunds + 1)
        expect(codeOf(validateDraft(step.post, unitOf))).toBe('ok')
        entries.push({ ...confirm(step.post, entries.length + 1), relatedEntryId })
      } else {
        const reversal = expectOk(reverse(step.reverse))
        entries = entries.map((e, i) => (i === step.reverse ? { ...e, reversedBy: id } : e))
        entries.push({ ...reversal, id, reversedBy: null, recordedAt: '2026-02-01T12:00:00Z' })
      }
    }
    const result = reverse(target)
    if (typeof expected === 'string') expect(codeOf(result)).toBe(expected)
    else {
      expect(expectOk(result)).toMatchObject({ kind: 'reversal', reverses: entryId(target + 1), postings: expected })
      expect(expectOk(result).postings).toHaveLength(expected.length)
    }
  })

  const entry = confirm(VALID_DRAFTS['compra en dólares'] as never)
  const reverseWith = (accounts: OperationContext['accounts']) =>
    buildReversal(entry, request, { accounts, hasActiveRefunds: false })

  it('con la apertura desconocida no interpreta el costo ni lo cierra', () => {
    expect(expectOk(reverseWith(contextOf({ dollars: null }).accounts)).postings).toHaveLength(entry.postings.length)
  })

  it('exige cuentas existentes y abiertas', () => {
    const { accounts } = contextOf()
    const dollars = accounts.get(idOf('dollars'))
    if (dollars === undefined) throw new Error('falta la cuenta')
    expect(codeOf(reverseWith(new Map()))).toBe('not_found')
    expect(codeOf(reverseWith(new Map([[idOf('dollars'), { ...dollars, status: 'closed' }]])))).toBe('account_closed')
  })
})

describe('lectura y concurrencia', () => {
  const position = (key: 'bank' | 'dollars', openingKnown = true): AccountPosition => ({
    accountId: idOf(key),
    productKind: 'checking',
    unit: ACCOUNTS[key].unit,
    status: 'open',
    version: 7,
    openingKnown,
    quantity: money(ACCOUNTS[key].unit, 10_000n),
    cost: money('CLP', key === 'bank' ? 10_000n : 90_000n),
  })
  const basisOf = (...accounts: AccountPosition[]): OperationBasis => {
    const basis = { bookUnit: 'CLP', accounts, refundOf: null } as const
    return OperationBasisSchema.parse(JSON.parse(JSON.stringify(basis)))
  }

  it('el asiento declara la versión de los saldos en otra moneda, y la solicitud cumple el contrato', () => {
    const operation = transfer('own_transfer', ['dollars', 10_000n], ['bank', 95_000n], [quote('USD', '950')])
    const { draft, basis } = build(operation, operationContext(basisOf(position('bank'), position('dollars'))))
    expect(draft).toMatchObject(
      VALID_DRAFTS['ganancia de cambio realizada al vender dólares'] ?? { kind: 'missing_fixture' },
    )
    expect(basis).toEqual({
      positions: [
        { accountId: idOf('dollars'), version: 7 },
        { accountId: idOf('bank'), version: 7 },
      ],
      refunded: null,
    })
    const request = { idempotency: operation.idempotency, draft, basis }
    expect(LEDGER_RPC.post_journal_entry.request.parse(JSON.parse(JSON.stringify(request)))).toEqual(request)
  })

  it('una apertura desconocida no se lee como un saldo', () => {
    const { accounts } = operationContext(basisOf(position('dollars', false)))
    expect(accounts.get(idOf('dollars'))?.position).toBeNull()
  })
})

describe('clasificación', () => {
  const category = (n: number) => `00000000-0000-4000-a000-${n.toString().padStart(12, '0')}` as never
  const part = (n: number, unit: 'CLP' | 'USD', minor: bigint) => ({
    categoryId: category(n),
    amount: money(unit, minor),
  })
  const purchase = confirm(VALID_DRAFTS['pérdida de cambio realizada al gastar dólares'] as never)

  it('reparte el gasto ordinario, sin la diferencia de cambio, y no toca el asiento', () => {
    const before = structuredClone(purchase)
    const shares = expectOk(
      classify(
        purchase,
        [1, 2, 3].map((n) => part(n, 'USD', n === 1 ? 334n : 333n)),
      ),
    )
    expect(shares.map((share) => share.book.minor)).toEqual(['2839', '2831', '2830'])
    expect(purchase).toEqual(before)
  })

  it('cualquier división exacta conserva el total contable', () => {
    fc.assert(
      fc.property(fc.array(fc.bigInt({ min: 1n, max: 10n ** 9n }), { minLength: 1, maxLength: 50 }), (amounts) => {
        const spent = amounts.reduce((a, b) => a + b, 0n)
        const entry = confirm(build(single('expense', 'dollars', spent, [quote('USD', '950.37')]), contextOf()).draft)
        const shares = expectOk(
          classify(
            entry,
            amounts.map((amount, i) => part(i, 'USD', amount)),
          ),
        )
        expect(shares.reduce((sum, share) => sum + BigInt(share.book.minor), 0n)).toBe(
          systemOf(entry.postings, 'expense'),
        )
      }),
    )
  })

  it.each([
    ['no suma el importe', 'split_mismatch', [part(1, 'USD', 999n)]],
    ['usa otra moneda', 'unit_mismatch', [part(1, 'CLP', 8_500n)]],
    ['compensa con un importe negativo', 'split_mismatch', [part(1, 'USD', 1_100n), part(2, 'USD', -100n)]],
    ['sin divisiones queda sin categoría', 'ok', []],
  ])('%s → %s', (_, code, splits) => {
    expect(codeOf(classify(purchase, splits))).toBe(code)
  })

  it.each([
    'saldo inicial de una cuenta',
    'transferencia propia con comisión',
    'pago de tarjeta, sin repetir el gasto',
  ])('no clasifica: %s', (name) => {
    expect(codeOf(classify(confirm(VALID_DRAFTS[name] as never), []))).toBe('invalid_input')
  })
})

it('todo borrador generado cumple el contrato público', () => {
  const { draft } = build(single('expense', 'dollars', 100n, [quote('USD', '950')]), contextOf())
  expect(JournalDraftSchema.parse(JSON.parse(JSON.stringify(draft)))).toEqual(draft)
})
