import {
  type AccountId,
  type CalendarDate,
  type CategoryRule,
  EntryIdSchema,
  type ImportBasis,
  type ImportedRecord,
  type ImportProposal,
  type PlanningBasis,
  PRODUCT_CLASS,
  RECONCILE_DAYS,
  type ReconcilableEntry,
  type SourceMovement,
  type UnlinkedMovement,
} from '@/contracts'
import { addDays } from '../credit/calendar'
import { foldText, similar } from '../ingestion/text'
import { minorOf, split } from '../money/money'
import { occurrencesOf, pendingInstallments } from '../planning'
import { installmentCandidates, occurrenceCandidates } from '../planning/candidates'

/** Hasta cuántos días separan al mismo hecho en dos fuentes que informan rápido. Más lejos es solo una posibilidad. */
const NEAR_DAYS = 3

type Account = ImportBasis['accounts'][number]
type Movement = { readonly record: ImportedRecord; readonly movement: SourceMovement }
type Match = ImportProposal['matches'][number]
type Operation = ImportProposal['operation']
type Blocker = ImportProposal['blockers'][number]

const days = (a: CalendarDate, b: CalendarDate) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000
type Dated = { readonly occurredOn: CalendarDate; readonly postedOn: CalendarDate }
/** Una fuente informa cuándo ocurrió y otra cuándo se contabilizó: vale la menor distancia. */
const apart = (a: Dated, b: Dated) =>
  Math.min(days(a.occurredOn, b.occurredOn), days(a.postedOn, b.postedOn), days(a.postedOn, b.occurredOn))

const signed = ({ direction, amount }: SourceMovement) => (direction === 'out' ? -minorOf(amount) : minorOf(amount))

/**
 * Si una cuota informada es de una compra ya registrada. Con el total basta que sea el mismo; sin él, la cuota tiene que ser
 * la que resulta de repartir la compra.
 */
function paysInstallment({ installment, amount, direction }: SourceMovement, total: bigint, entry: ReconcilableEntry) {
  if (installment?.part !== 'one' || direction !== 'out' || entry.installments !== installment.count) return false
  if (total >= 0n) return false
  if (installment.total !== null) return minorOf(installment.total) === -total
  const parts = split({ ...amount, minor: (-total).toString() }, Array<bigint>(installment.count).fill(1n))
  return parts[installment.number - 1]?.minor === amount.minor
}

function matchOf({ record, movement }: Movement, entry: ReconcilableEntry): Match | null {
  const leg = entry.legs.find(({ accountId }) => accountId === record.accountId)
  if (leg === undefined || leg.amount.unit !== movement.amount.unit) return null
  // Otra fila del mismo documento ya es este asiento: son dos hechos iguales, no uno.
  if (entry.evidence.some((known) => known.batchId === record.batchId && known.accountId === record.accountId)) {
    return null
  }
  const describes = similar(movement.description, entry.description)
  const { entryId } = entry
  // Una misma fuente no informa dos veces lo mismo: lo repetido ya se reconoció por su clave. Parecerse no alcanza.
  const reported = entry.evidence.some(
    (known) => known.sourceId === record.sourceId && known.accountId === record.accountId,
  )
  if (movement.installment?.part === 'one') {
    if (!paysInstallment(movement, minorOf(leg.amount), entry) || entry.occurredOn > movement.postedOn) return null
    const signals: Match['signals'] = describes ? ['installments', 'description'] : ['installments']
    return { entryId, strength: describes ? 'strong' : 'possible', signals }
  }
  const distance = apart(movement, entry)
  if (minorOf(leg.amount) !== signed(movement) || distance > RECONCILE_DAYS) return null
  const signals: Match['signals'] = []
  if (distance <= NEAR_DAYS) signals.push('date')
  if (describes) signals.push('description')
  return { entryId, strength: signals.length === 2 && !reported ? 'strong' : 'possible', signals }
}

/** Lo que distingue a dos registros iguales es solo su clave: si uno coincide con un asiento, el otro también. */
const twins = (a: Movement, b: Movement) =>
  a.record.batchId === b.record.batchId &&
  a.record.accountId === b.record.accountId &&
  signed(a.movement) === signed(b.movement) &&
  apart(a.movement, b.movement) <= NEAR_DAYS &&
  similar(a.movement.description, b.movement.description)

function matchesOf(item: Movement, all: readonly Movement[], entries: readonly ReconcilableEntry[]): Match[] {
  const found = entries.flatMap((entry) => {
    const match = matchOf(item, entry)
    return match === null ? [] : [{ match, distance: apart(item.movement, entry) }]
  })
  const strong = found.filter(({ match }) => match.strength === 'strong').length
  const repeated = all.some((other) => other !== item && twins(item, other))
  const rank = { strong: 0, possible: 1 }
  return found
    .map(({ match, distance }) => ({
      // Con dos candidatos parejos, o dos filas para uno solo, ninguno es seguro.
      match: strong > 1 || repeated ? { ...match, strength: 'possible' as const } : match,
      distance,
    }))
    .sort(
      (a, b) =>
        rank[a.match.strength] - rank[b.match.strength] ||
        b.match.signals.length - a.match.signals.length ||
        a.distance - b.distance,
    )
    .map(({ match }) => match)
}

const sameAmount = (a: SourceMovement, b: SourceMovement) =>
  a.amount.unit === b.amount.unit && a.amount.minor === b.amount.minor && apart(a, b) <= NEAR_DAYS

const duplicatesOf = (item: Movement, all: readonly Movement[]) =>
  all
    .filter(
      (other) =>
        other.record.batchId !== item.record.batchId &&
        other.record.accountId !== null &&
        other.record.accountId === item.record.accountId &&
        other.movement.direction === item.movement.direction &&
        other.movement.installment?.part === item.movement.installment?.part &&
        sameAmount(item.movement, other.movement),
    )
    .map(({ record }) => record.id)

/** Entre cuentas propias. Que coincida el importe no basta: al menos una fuente tiene que decir que es un traspaso o un pago. */
const BETWEEN: ReadonlySet<string> = new Set(['transfer', 'card_payment', 'loan_payment'])
const counterpartsOf = (item: Movement, all: readonly Movement[]) =>
  all
    .filter(
      (other) =>
        other.record.accountId !== null &&
        item.record.accountId !== null &&
        other.record.accountId !== item.record.accountId &&
        other.movement.direction !== item.movement.direction &&
        (BETWEEN.has(other.movement.nature) || BETWEEN.has(item.movement.nature)) &&
        sameAmount(item.movement, other.movement),
    )
    .map(({ record }) => record.id)

/** Saldo todavía no registra un avance en efectivo, el interés de una tarjeta ni un cargo en un crédito. */
const unsupported = ({ nature, direction }: SourceMovement, { productKind }: Account) =>
  PRODUCT_CLASS[productKind] === 'liability' &&
  direction === 'out' &&
  (productKind !== 'credit_card' || nature === 'withdrawal' || nature === 'interest')

/** Qué operación registraría el movimiento. `null` si la fuente no alcanza para saberlo y la persona tiene que elegir. */
function operationOf({ nature, direction }: SourceMovement, account: Account, own: boolean): Operation {
  if (PRODUCT_CLASS[account.productKind] === 'liability') {
    if (direction === 'out') return 'expense'
    if (nature === 'refund') return 'refund'
    return BETWEEN.has(nature) ? 'debt_payment' : null
  }
  if (nature === 'card_payment' || nature === 'loan_payment') return direction === 'out' ? 'debt_payment' : null
  if (own || nature === 'withdrawal') return 'own_transfer'
  if (direction === 'out') return 'expense'
  return nature === 'refund' ? 'refund' : 'income'
}

function obligationsOf(
  { record, movement }: Movement,
  operation: Operation,
  { recurrences, loans, overview }: Obligations,
): ImportProposal['obligations'] {
  const { accountId, id } = record
  if (accountId === null || operation === null) return []
  // Se busca igual que con un movimiento ya registrado: `entryId` solo identifica aquí al candidato.
  const as = (kind: UnlinkedMovement['kind'], on: AccountId): UnlinkedMovement[] => [
    {
      ...{ entryId: EntryIdSchema.parse(id), kind, accountId: on },
      ...{ occurredOn: movement.occurredOn, description: movement.description, amount: movement.amount },
    },
  ]
  if (operation === 'debt_payment') {
    return loans.flatMap((loan) =>
      pendingInstallments(loan).flatMap((installment) =>
        installmentCandidates(loan, installment, as('debt_payment', loan.accountId)).map(({ exact }) => ({
          ref: {
            ...{ kind: 'loan' as const, accountId: loan.accountId },
            ...{ number: installment.number, expectedOn: installment.dueOn },
          },
          exact,
        })),
      ),
    )
  }
  if (operation !== 'expense' && operation !== 'income') return []
  return recurrences.flatMap((recurrence) =>
    occurrencesOf(recurrence, addDays(overview.today, 15)).flatMap((occurrence) =>
      occurrenceCandidates(occurrence, as(operation, accountId)).map(({ exact }) => ({
        ref: { kind: 'recurrence' as const, recurrenceId: recurrence.id, expectedOn: occurrence.expectedOn },
        exact,
      })),
    ),
  )
}

const scopes = ({ accountId, institutionId, direction }: CategoryRule) =>
  Number(accountId !== null) + Number(institutionId !== null) + Number(direction !== null)

function categoryOf({ record, movement }: Movement, rules: readonly CategoryRule[]): ImportProposal['category'] {
  const text = foldText(movement.description)
  const [rule] = rules
    .filter(
      ({ enabled, contains, direction, institutionId, accountId }) =>
        enabled &&
        text.includes(foldText(contains)) &&
        (direction === null || direction === movement.direction) &&
        (institutionId === null || institutionId === record.institutionId) &&
        (accountId === null || accountId === record.accountId),
    )
    .sort((a, b) => scopes(b) - scopes(a) || b.contains.length - a.contains.length || a.id.localeCompare(b.id))
  return rule === undefined ? null : { categoryId: rule.categoryId, ruleId: rule.id }
}

type Obligations = Pick<PlanningBasis, 'recurrences' | 'loans' | 'overview'>

const nothing = (recordId: string, blockers: Blocker[]): ImportProposal => ({
  ...{ recordId, matches: [], duplicates: [], counterparts: [], obligations: [], operation: null, category: null },
  blockers,
})

function blockerOf(account: Account | undefined, postedOn: CalendarDate): Blocker | null {
  if (account === undefined) return 'account_missing'
  if (account.status === 'closed') return 'account_closed'
  return postedOn < account.openedOn ? 'before_opening' : null
}

/** Lo que impide registrar el movimiento en su cuenta, o en todas las que podrían ser la otra: con una libre se puede elegir. */
function accountBlockers(account: Account | undefined, others: (Account | undefined)[], postedOn: CalendarDate) {
  const own = blockerOf(account, postedOn)
  if (own !== null) return [own]
  const found = others.map((other) => blockerOf(other, postedOn))
  return found.every((blocker) => blocker !== null) ? found.slice(0, 1) : []
}

/**
 * Qué hacer con cada pendiente. Solo compara y propone: nada se fusiona, se vincula ni se clasifica aquí, y un importe igual
 * nunca basta para afirmar que dos hechos son el mismo.
 */
export function proposeAll(basis: ImportBasis, planning: Obligations): ImportProposal[] {
  const accounts = new Map(basis.accounts.map((account) => [account.accountId, account]))
  const movements = basis.pending.flatMap((record): Movement[] =>
    record.content.type === 'movement' ? [{ record, movement: record.content.movement }] : [],
  )
  const byId = new Map(movements.map((item) => [item.record.id, item]))
  return basis.pending.map((record) => {
    const account = record.accountId === null ? undefined : accounts.get(record.accountId)
    const item = byId.get(record.id)
    if (item === undefined) {
      const { content } = record
      return nothing(record.id, account === undefined || content.type !== 'statement' ? ['account_missing'] : [])
    }
    const { movement } = item
    const counterparts = counterpartsOf(item, movements)
    const others = counterparts.map((id) => accounts.get(byId.get(id)?.record.accountId as AccountId))
    const blockers = accountBlockers(account, others, movement.postedOn)
    if (account === undefined) return { ...nothing(record.id, blockers), category: categoryOf(item, basis.rules) }
    const blocked = unsupported(movement, account)
    const operation = blocked ? null : operationOf(movement, account, counterparts.length > 0)
    if (blocked) blockers.push('operation_unsupported')
    if (movement.installment?.part === 'one' && movement.installment.total === null) {
      blockers.push('installment_total_missing')
    }
    return {
      recordId: record.id,
      matches: matchesOf(item, movements, basis.entries),
      duplicates: duplicatesOf(item, movements),
      counterparts,
      obligations: obligationsOf(item, operation, planning),
      operation,
      category: operation === 'expense' || operation === 'income' ? categoryOf(item, basis.rules) : null,
      blockers,
    }
  })
}
