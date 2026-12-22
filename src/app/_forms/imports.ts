import { importDocument, inspectDocument, MAX_DOCUMENT_BYTES } from '@/application/ingestion/documents'
import {
  confirmRecord,
  confirmStatement,
  linkRecord,
  type ReviewedOperation,
  readImports,
} from '@/application/ingestion/review'
import { syncFeed } from '@/application/ingestion/sync'
import type { SaldoSession } from '@/application/ports'
import { ERROR_MESSAGE, type FormState } from '@/components/forms/state'
import {
  AccountIdSchema,
  CategoryIdSchema,
  EntryIdSchema,
  InstitutionIdSchema,
  LinkSourceAccountRequestSchema,
  ObligationRefSchema,
  type ResolveImportRecordRequest,
  ResolveImportRecordRequestSchema,
  SaveCategoryRuleRequestSchema,
} from '@/contracts'
import { deploymentOf } from '@/infrastructure/deployment'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { openLocalMailbox } from '@/infrastructure/local/mailbox'
import { isDebt, KINDS, type Kind } from '../automatizacion/operations'
import {
  accountUnits,
  amount,
  firstClosingFor,
  type Handler,
  Invalid,
  installmentCount,
  keyOf,
  NO_READ,
  outcome,
  parsed,
  quotes,
  required,
  text,
} from './submit'

export type Preview = {
  institution: string
  source: string
  evidence: string
  notices: { code: string; locator: string | null }[]
  sections: {
    ref: string | null
    unit: string
    movements: number
    statement: boolean
    period: { from: string; to: string } | null
    /** Cuentas que pueden recibirla. */
    accounts: { id: string; name: string }[]
    /** La que ya se vinculó antes con esta identificación. */
    linked: string
  }[]
}
export type UploadState = { form: FormState; preview: Preview | null; needsPassword?: boolean }

async function document(form: FormData) {
  const file = form.get('file')
  if (!(file instanceof File) || file.size === 0) throw new Invalid('Elige un archivo.')
  if (file.size > MAX_DOCUMENT_BYTES) throw new Invalid('El archivo pesa más de 5 MB.')
  const institution = text(form, 'institution')
  const password = form.get('documentPassword')
  if (password !== null && (typeof password !== 'string' || password.length > 256))
    throw new Invalid('La contraseña del PDF no es válida.')
  return {
    ...(typeof password === 'string' && password.length ? { password } : {}),
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
    institutionId: institution ? parsed(InstitutionIdSchema, institution) : null,
  }
}

const failed = (message: string): UploadState => ({ form: { status: 'error', message }, preview: null })

/** Con `intent=revisar` solo muestra lo que contiene; si no, lo recibe. Importar no registra ningún movimiento. */
export async function uploadDocument(app: SaldoSession, form: FormData): Promise<UploadState> {
  const upload = await document(form)
  if (text(form, 'intent') === 'revisar') {
    const [inspected, accounts, basis] = await Promise.all([
      inspectDocument(upload, CATALOG),
      app.reader.accounts(),
      app.imports.basis(),
    ])
    if (!inspected.ok)
      return inspected.error.detail === 'pdf:protected'
        ? { ...failed('Ingresa la contraseña de este PDF e inténtalo nuevamente.'), needsPassword: true }
        : failed(ERROR_MESSAGE[inspected.error.code])
    if (!accounts.ok || !basis.ok) return failed(`${ERROR_MESSAGE.unavailable} No se guardó nada.`)
    const { institutionId, sourceId, parsed: content } = inspected.value
    const institution = CATALOG.institutions.find(({ id }) => id === institutionId)
    const source = institution?.documents.find(({ profile }) => profile.id === sourceId)?.profile
    return {
      form: { status: 'idle' },
      needsPassword: upload.password !== undefined,
      preview: {
        institution: institution?.name ?? institutionId,
        source: source?.label ?? sourceId,
        evidence: source?.evidence ?? 'synthetic',
        notices: content.notices,
        sections: content.sections.map(({ account, movements, statement, period }) => ({
          ref: account.ref,
          unit: account.unit,
          movements: movements.length,
          statement: statement !== null,
          period,
          accounts: accounts.value
            .filter(
              (item) =>
                item.status === 'open' && item.unit === account.unit && account.products.includes(item.productKind),
            )
            .map(({ id, name }) => ({ id, name })),
          linked:
            basis.value.links.find(
              (link) => link.institutionId === institutionId && link.ref === account.ref && link.unit === account.unit,
            )?.accountId ?? '',
        })),
      },
    }
  }
  const accounts = form.getAll('account').map((value) => (value ? parsed(AccountIdSchema, value) : null))
  if (accounts.every((account) => account === null)) return failed('Elige la cuenta de al menos una sección.')
  const received = await importDocument({ ...upload, accounts }, { ...CATALOG, imports: app.imports })
  if (!received.ok && received.error.detail === 'pdf:protected')
    return { ...failed('Ingresa la contraseña de este PDF e inténtalo nuevamente.'), needsPassword: true }
  const state = outcome(received, ({ outcome: how, added, known }) => ({
    status: 'done',
    message: [
      how === 'replayed'
        ? 'Este documento ya estaba cargado; no se duplicó.'
        : `${added} por confirmar. Tus saldos no cambiaron.`,
      // Dos compras iguales el mismo día, cada una en su documento, no se distinguen de un período repetido.
      known ? `${known} no se agregaron por ser iguales a otros ya recibidos: revisa que no falte ninguno.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  }))
  return { form: state, preview: null }
}

const resolve = async (app: SaldoSession, request: unknown, done: string): Promise<FormState> =>
  outcome(
    await app.imports.resolve(parsed<ResolveImportRecordRequest>(ResolveImportRecordRequestSchema, request)),
    () => ({ status: 'done', message: done }),
  )

export const dismissImport: Handler = (app, form) =>
  resolve(app, { action: 'dismiss', recordId: text(form, 'recordId'), note: null }, 'Descartado.')

export const reopenImport: Handler = (app, form) =>
  resolve(app, { action: 'reopen', recordId: text(form, 'recordId') }, 'Vuelve a estar por confirmar.')

export const linkImport: Handler = async (app, form) =>
  outcome(
    await linkRecord(
      { recordId: required(form, 'recordId', 'el registro'), entryId: parsed(EntryIdSchema, text(form, 'entryId')) },
      app,
    ),
    () => ({ status: 'done', message: 'Vinculado. El movimiento no cambió.' }),
  )

/** Si la fuente identifica la cuenta, se recuerda el vínculo; si no, se asigna solo a este registro. */
export const assignImport: Handler = async (app, form) => {
  const pick = await accountUnits(app)
  if (!pick) return NO_READ
  const account = pick(form, 'accountId')
  const recordId = required(form, 'recordId', 'el registro')
  const detail = await app.imports.record(recordId)
  if (!detail.ok) return outcome(detail, () => NO_READ)
  const { record } = detail.value
  if (record.state !== 'pending') throw new Invalid('Solo puedes cambiar la cuenta de registros por confirmar.')
  if (record.account.ref === null || record.accountId !== null) {
    return resolve(app, { action: 'assign', recordId, accountId: account.id }, 'Cuenta asignada.')
  }
  const { institutionId, account: source } = record
  return outcome(
    await app.imports.linkAccount({ institutionId, ref: record.account.ref, unit: source.unit, accountId: account.id }),
    () => ({ status: 'done', message: 'Cuenta asignada. También regirá para lo que llegue.' }),
  )
}

export const changeSourceAccount: Handler = async (app, form) => {
  const request = parsed(LinkSourceAccountRequestSchema, {
    institutionId: text(form, 'institutionId'),
    ref: text(form, 'ref'),
    unit: text(form, 'unit'),
    accountId: text(form, 'accountId'),
  })
  const basis = await app.imports.basis()
  if (!basis.ok) return outcome(basis, () => NO_READ)
  const existing = basis.value.links.some(
    (link) => link.institutionId === request.institutionId && link.ref === request.ref && link.unit === request.unit,
  )
  if (!existing) throw new Invalid('No se encontró el vínculo. Recarga Automatización.')
  return outcome(await app.imports.linkAccount(request), () => ({
    status: 'done',
    message: 'Vínculo actualizado.',
  }))
}

export const saveStatement: Handler = async (app, form) =>
  outcome(await confirmStatement({ recordId: required(form, 'recordId', 'el registro') }, app), () => ({
    status: 'done',
    message: 'Estado de cuenta guardado. No creó compras ni cambió tu deuda.',
  }))

function obligationOf(form: FormData) {
  const written = text(form, 'obligation')
  if (!written) return null
  try {
    return parsed(ObligationRefSchema, JSON.parse(written))
  } catch {
    throw new Invalid(ERROR_MESSAGE.invalid_input)
  }
}

/** Registra lo revisado. La clave de idempotencia sale del registro, así que repetirlo no duplica. */
export const confirmImport: Handler = async (app, form) => {
  const pick = await accountUnits(app)
  const accounts = await app.reader.accounts()
  if (!pick || !accounts.ok) return NO_READ
  const recordId = required(form, 'recordId', 'el registro')
  const detail = await app.imports.record(recordId)
  if (!detail.ok) return outcome(detail, () => NO_READ)
  const { record } = detail.value
  const own = accounts.value.find(({ id }) => id === record.accountId)
  if (record.content.type !== 'movement' || !own) throw new Invalid('Asigna primero la cuenta.')
  const { direction } = record.content.movement
  const kind = text(form, 'kind') as Kind
  if (!(kind in KINDS)) throw new Invalid(ERROR_MESSAGE.invalid_input)
  const { type } = KINDS[kind]
  const occurredOn = required(form, 'occurredOn', 'la fecha')
  const common = {
    type,
    occurredOn,
    postedOn: required(form, 'postedOn', 'la fecha contable'),
    description: required(form, 'description', 'la descripción'),
  }
  let operation: Record<string, unknown>
  if (type === 'own_transfer' || type === 'debt_payment') {
    const other = pick(form, 'otherAccountId')
    const [from, to] = direction === 'out' ? [own, other] : [other, own]
    if (type === 'debt_payment' && !isDebt(accounts.value.find(({ id }) => id === to.id)?.productKind ?? 'cash')) {
      throw new Invalid('Un pago de deuda va hacia una tarjeta o un crédito.')
    }
    const value = amount(form, 'amount', own.unit, 'el importe')
    let counter = value
    if (other.unit !== own.unit) counter = amount(form, 'otherAmount', other.unit, `el importe en ${other.unit}`)
    const [amountOut, amountIn] = direction === 'out' ? [value, counter] : [counter, value]
    operation = {
      ...common,
      fromAccountId: from.id,
      toAccountId: to.id,
      amountOut,
      amountIn,
      fee: text(form, 'fee') ? amount(form, 'fee', from.unit, 'la comisión') : null,
      fxQuotes: [
        ...quotes(form, 'rate', own.unit, occurredOn),
        ...(other.unit === own.unit ? [] : quotes(form, 'otherRate', other.unit, occurredOn)),
      ],
    }
  } else {
    operation = {
      ...common,
      accountId: own.id,
      amount: amount(form, 'amount', own.unit, 'el importe'),
      fxQuotes: quotes(form, 'rate', own.unit, occurredOn),
      ...(type === 'refund'
        ? {
            relatedEntryId: required(form, 'relatedEntryId', 'la compra devuelta'),
            historicalPortion: text(form, 'portionAmount')
              ? {
                  amount: amount(form, 'portionAmount', own.unit, 'la porción devuelta'),
                  reference: required(form, 'portionReference', 'el respaldo de la porción devuelta'),
                }
              : null,
          }
        : {}),
    }
  }
  const categoryText = text(form, 'category')
  const category = categoryText ? parsed(CategoryIdSchema, categoryText) : null
  const reviewed = operation as ReviewedOperation
  const splits = category && 'amount' in reviewed ? [{ categoryId: category, amount: reviewed.amount }] : ([] as const)
  const count = installmentCount(form)
  const result = await confirmRecord(
    {
      recordId,
      operation: reviewed,
      splits,
      installments:
        count > 1 && type === 'expense'
          ? { count, firstClosingOn: await firstClosingFor(app, form, own.id, reviewed.postedOn) }
          : null,
      obligation: obligationOf(form),
      also: form.getAll('also').map(String),
    },
    { ...app, reviews: app.reviews },
  )
  // La regla es aparte: si falla, el movimiento ya quedó registrado y se dice.
  let ruleSaved = true
  const contains = text(form, 'ruleText')
  if (result.ok && result.value.state === 'posted' && category && contains) {
    const rule = SaveCategoryRuleRequestSchema.safeParse({
      idempotency: { ...keyOf(form), reference: `${keyOf(form).reference}:regla` },
      ...{ ruleId: null, contains, direction, institutionId: record.institutionId, accountId: null },
      ...{ categoryId: category, enabled: true },
    })
    ruleSaved = rule.success && (await app.imports.saveRule(rule.data)).ok
  }
  return outcome(result, (value) =>
    value.state === 'needs_review'
      ? {
          status: 'done',
          message: 'Quedó en la cola de revisión: faltan datos para confirmarlo. Todavía no cambia tus saldos.',
          href: '/revision',
          linkLabel: 'Ver la cola de revisión',
        }
      : {
          status: 'done',
          message: [
            'Registrado.',
            value.classification?.ok === false ? 'La categoría no se guardó: asígnala desde el movimiento.' : '',
            value.installments?.ok === false ? 'Las cuotas no se guardaron: agrégalas desde el movimiento.' : '',
            value.obligation?.ok === false ? 'No se marcó la obligación: vincúlala desde Planificación.' : '',
            value.also.some((item) => !item.result.ok) ? 'El otro lado sigue por confirmar.' : '',
            ruleSaved ? '' : 'La regla no se guardó.',
          ]
            .filter(Boolean)
            .join(' '),
          href: `/movimientos/${value.posted.entryId}`,
          linkLabel: 'Ver el movimiento',
        },
  )
}

export const syncMailbox: Handler = async (app) => {
  if (deploymentOf(process.env).kind !== 'synthetic')
    return { status: 'error', message: 'No hay una fuente de correo conectada.' }
  const mailbox = await openLocalMailbox()
  if (!mailbox) {
    return { status: 'error', message: 'No hay buzón ficticio. Prepáralo con pnpm db:local --escenario.' }
  }
  const synced = await syncFeed(mailbox, (institution) => institution.mails, {
    imports: app.imports,
    institutions: CATALOG.institutions,
  })
  return outcome(synced, ({ added, unreadable }) => ({
    status: 'done',
    message: [
      added ? `${added} por confirmar.` : 'No hay nada nuevo.',
      unreadable ? `Avisos sin leer: ${unreadable}. Puede faltar un movimiento.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  }))
}

export const toggleRule: Handler = async (app, form) => {
  const imports = await readImports(app)
  if (!imports.ok) return outcome(imports, () => NO_READ)
  const rule = imports.value.basis.rules.find(({ id }) => id === text(form, 'ruleId'))
  if (!rule) throw new Invalid(ERROR_MESSAGE.not_found)
  const { id: ruleId, enabled, ...rest } = rule
  const request = parsed(SaveCategoryRuleRequestSchema, {
    idempotency: keyOf(form),
    ...rest,
    ruleId,
    enabled: !enabled,
  })
  return outcome(await app.imports.saveRule(request), () => ({
    status: 'done',
    message: enabled ? 'Regla desactivada.' : 'Regla activada.',
  }))
}
