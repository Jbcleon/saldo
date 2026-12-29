import { randomUUID } from 'node:crypto'
import { ClipboardCheck, FileText, Wallet } from 'lucide-react'
import Link from 'next/link'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { categoryLabel } from '@/components/forms/operation-form'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { SectionPanel } from '@/components/ui/section-panel'
import { Notice } from '@/components/ui/states'
import type { Category, ImportBasis, ImportProposal, ImportRecordDetail, Money, SourceMovement } from '@/contracts'
import * as actions from '../../../_forms/actions'
import { BLOCKER_LABEL, NATURE_LABEL, SIGNAL_LABEL, STATE_LABEL, signed } from '../../labels'
import { KINDS, type Kind, kindOf, kindsFor, otherSides } from '../../operations'

type Named = { id: string; name: string; unit: string }

export type ReviewProps = {
  record: ImportRecordDetail['record']
  /** `null` si ya no está pendiente o no cabe en la revisión. */
  proposal: ImportProposal | null
  basis: ImportBasis
  accounts: readonly Named[]
  categories: readonly Category[]
  chosen: string
}

/** El importe como se escribe en un campo. */
function written({ minor, scale }: Money) {
  if (scale === 0) return minor
  const digits = minor.padStart(scale + 1, '0')
  return `${digits.slice(0, -scale)},${digits.slice(-scale)}`
}

const hidden = (recordId: string) => <input type="hidden" name="recordId" value={recordId} />

function Dismiss({ recordId }: { recordId: string }) {
  return (
    <DetailDialog title="Descartar aviso" trigger="Descartar" className={buttonStyles()}>
      <ActionForm action={actions.dismissImport} submitLabel="Descartar aviso" variant="secondary">
        {hidden(recordId)}
        <p className="field-wide text-ink-soft text-sm">Puedes volver a revisar este aviso desde su detalle.</p>
      </ActionForm>
    </DetailDialog>
  )
}

function Matches({
  record,
  proposal,
  basis,
  accounts,
}: Pick<ReviewProps, 'record' | 'basis' | 'accounts'> & { proposal: ImportProposal }) {
  if (proposal.matches.length === 0) return null
  return (
    <SectionPanel title="¿Ya está registrado?" icon={ClipboardCheck}>
      <ul className="divide-y divide-rule">
        {proposal.matches.map((match) => {
          const entry = basis.entries.find(({ entryId }) => entryId === match.entryId)
          if (!entry) return null
          const movement = record.content.type === 'movement' ? record.content.movement : null
          const matchedLeg = entry.legs.find(({ accountId }) => accountId === record.accountId)
          return (
            <li key={match.entryId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <Link href={`/movimientos/${entry.entryId}`} className="font-medium underline underline-offset-4">
                  {entry.description}
                </Link>
                <p className="text-ink-soft text-sm">
                  {formatFullDay(entry.occurredOn)}, {entry.evidence.length ? 'Con respaldo' : 'Registrado a mano'}
                </p>
                <p className="text-ink-soft text-sm">
                  {match.strength === 'strong' ? 'Muy probable' : 'Posible'}: coinciden el importe, la cuenta
                  {match.signals.map((signal) => `, ${SIGNAL_LABEL[signal]}`).join('')}
                </p>
                {movement && matchedLeg ? (
                  <dl className="mt-2 grid gap-2 rounded-md bg-paper p-3 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="font-medium">Aviso</dt>
                      <dd>
                        {formatFullDay(movement.occurredOn)} <Amount value={signed(movement)} />
                      </dd>
                    </div>
                    <div>
                      <dt className="font-medium">Registrado</dt>
                      <dd>
                        {formatFullDay(entry.occurredOn)} <Amount value={matchedLeg.amount} />
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="sr-only">Cuenta</dt>
                      <dd>{accounts.find(({ id }) => id === matchedLeg.accountId)?.name ?? 'Cuenta vinculada'}</dd>
                    </div>
                  </dl>
                ) : null}
              </div>
              <ActionForm action={actions.linkImport} submitLabel="Vincular con este movimiento" variant="secondary">
                {hidden(record.id)}
                <input type="hidden" name="entryId" value={entry.entryId} />
              </ActionForm>
            </li>
          )
        })}
      </ul>
    </SectionPanel>
  )
}

function Confirm({
  record,
  movement,
  proposal,
  basis,
  accounts,
  categories,
  kind,
}: ReviewProps & { movement: SourceMovement; proposal: ImportProposal; kind: Kind }) {
  const { type } = KINDS[kind]
  const own = accounts.find(({ id }) => id === record.accountId) as Named
  const moves = type === 'own_transfer' || type === 'debt_payment'
  const named = new Map(accounts.map((account) => [account.id, account]))
  const others = moves
    ? otherSides(kind, movement.direction, own.id, basis).flatMap(({ accountId }) => named.get(accountId) ?? [])
    : []
  const foreign = own.unit !== 'CLP' || others.some(({ unit }) => unit !== own.unit)
  const installment = type === 'expense' ? movement.installment : null
  // De una cuota se registra la compra completa; sin su total, lo escribe la persona.
  const amount = installment?.part === 'one' ? installment.total : movement.amount
  const counterparts = moves ? basis.pending.filter(({ id }) => proposal.counterparts.includes(id)) : []

  return (
    <ActionForm
      key={kind}
      action={actions.confirmImport}
      reference={randomUUID()}
      submitLabel={`Confirmar ${KINDS[kind].label.toLowerCase()}`}
      secondaryAction={<Dismiss recordId={record.id} />}
    >
      {hidden(record.id)}
      <input type="hidden" name="kind" value={kind} />
      {moves ? (
        <Select label={movement.direction === 'out' ? 'Hacia' : 'Desde'} name="otherAccountId" required>
          <option value="">Elige una cuenta</option>
          {others.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} ({account.unit})
            </option>
          ))}
        </Select>
      ) : null}
      {type === 'refund' ? (
        <>
          <Select label="Compra devuelta" name="relatedEntryId" required>
            <option value="">Elige el movimiento</option>
            {basis.entries
              .filter((entry) => entry.kind === 'expense' && entry.legs.some((leg) => leg.accountId === own.id))
              .map((entry) => (
                <option key={entry.entryId} value={entry.entryId}>
                  {entry.description}, {formatFullDay(entry.occurredOn)}
                </option>
              ))}
          </Select>
          <AmountField
            label={`Parte de la compra devuelta (${own.unit === 'CLF' ? 'UF' : own.unit})`}
            name="portionAmount"
            hint="El importe de la compra original que respalda esta devolución."
            required
          />
          <Field label="Respaldo de esa parte" name="portionReference" maxLength={120} required />
        </>
      ) : null}
      <AmountField
        label={installment ? `Total de la compra (${own.unit})` : `Importe (${own.unit})`}
        name="amount"
        defaultValue={amount ? written(amount) : ''}
        required
      />
      {moves && others.some(({ unit }) => unit !== own.unit) ? (
        <AmountField label="Importe en la otra cuenta" name="otherAmount" hint="Solo si tiene otra moneda." />
      ) : null}
      {installment ? (
        <>
          <Field
            label="Cuotas sin interés"
            name="installments"
            inputMode="numeric"
            defaultValue={String(installment.count)}
            hint="Déjalo vacío si no corresponde."
          />
          <Field
            label="Primer cierre"
            name="firstClosingOn"
            type="date"
            required={installment.part === 'one' && installment.number > 1}
            hint={
              installment.part === 'one' && installment.number > 1
                ? `Este cargo es la cuota ${installment.number}: indica el cierre de la primera.`
                : 'Opcional. Se propone según la tarjeta.'
            }
          />
        </>
      ) : null}
      {moves ? null : (
        <Select label="Categoría" name="category" defaultValue={proposal.category?.categoryId ?? ''}>
          <option value="">Sin categoría</option>
          {categories
            .filter((category) => !category.archived)
            .map((category) => (
              <option key={category.id} value={category.id}>
                {categoryLabel(category, categories as Category[])}
              </option>
            ))}
        </Select>
      )}
      <Field label="Descripción" name="description" defaultValue={movement.description} maxLength={120} required />
      <Field
        label="Fecha"
        name="occurredOn"
        type="date"
        defaultValue={movement.occurredOn}
        max={basis.today}
        required
      />
      <Field
        label="Fecha contable"
        name="postedOn"
        type="date"
        defaultValue={movement.postedOn}
        max={basis.today}
        required
      />
      {moves ? <AmountField label="Comisión" name="fee" hint="Opcional, en la moneda de origen." /> : null}
      {foreign ? (
        <AmountField
          label={own.unit === 'CLP' ? 'Tasa de la otra cuenta en pesos' : `Pesos por 1 ${own.unit}`}
          name={own.unit === 'CLP' ? 'otherRate' : 'rate'}
          hint="Opcional. Solo si tienes la tasa real."
        />
      ) : null}
      {proposal.obligations.length ? (
        <Select label="Cumple" name="obligation" hint="Marca como pagado lo que estaba planificado.">
          <option value="">Nada de lo planificado</option>
          {proposal.obligations.map(({ ref, exact }) => (
            <option key={JSON.stringify(ref)} value={JSON.stringify(ref)}>
              {ref.kind === 'loan'
                ? `Cuota ${ref.number} del crédito`
                : `Lo esperado el ${formatFullDay(ref.expectedOn)}`}
              {exact ? '' : ' (importe distinto)'}
            </option>
          ))}
        </Select>
      ) : null}
      {counterparts.map((other) => (
        <label key={other.id} className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" name="also" value={other.id} />
          <span>
            Es el otro lado de{' '}
            {other.content.type === 'movement' ? `«${other.content.movement.description}»` : 'un registro'} en{' '}
            {named.get(other.accountId ?? '')?.name ?? 'otra cuenta'}
          </span>
        </label>
      ))}
      {moves || type === 'refund' ? null : (
        <Field
          label="Recordar la categoría cuando diga"
          name="ruleText"
          maxLength={60}
          hint="Opcional. Con al menos 3 letras, se propondrá la próxima vez."
        />
      )}
    </ActionForm>
  )
}

export function Review(props: ReviewProps) {
  const { record, proposal, basis, accounts, chosen } = props
  const { content, state } = record
  const account = accounts.find(({ id }) => id === record.accountId)
  const alternatives = basis.accounts.filter(
    (item) =>
      item.status === 'open' &&
      item.unit === record.account.unit &&
      record.account.products.includes(item.productKind) &&
      item.accountId !== record.accountId,
  )
  const accountForm = (
    <ActionForm
      action={actions.assignImport}
      submitLabel={account ? 'Guardar cuenta' : 'Asignar cuenta'}
      secondaryAction={account ? undefined : <Dismiss recordId={record.id} />}
    >
      {hidden(record.id)}
      <Select label="¿De qué cuenta es?" name="accountId" required>
        <option value="">Elige una cuenta</option>
        {alternatives.map(({ accountId }) => (
          <option key={accountId} value={accountId}>
            {accounts.find(({ id }) => id === accountId)?.name}
          </option>
        ))}
      </Select>
    </ActionForm>
  )
  const header = (
    <SectionPanel title="Detalle del aviso" icon={FileText}>
      <div className="space-y-1">
        <p className="text-ink-soft text-sm">
          {STATE_LABEL[state]}
          {content.type === 'movement'
            ? `: ${NATURE_LABEL[content.movement.nature]} del ${formatFullDay(content.movement.occurredOn)}`
            : ''}
        </p>
        <p className="break-words font-medium">
          {content.type === 'movement'
            ? content.movement.description
            : `Estado de cuenta al ${formatFullDay(content.statement.closingOn)}`}
        </p>
        <Amount
          value={content.type === 'movement' ? signed(content.movement) : content.statement.total}
          className="font-semibold text-3xl"
        />
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-rule border-t pt-4">
        <dl className="min-w-0 text-sm">
          <dt className="text-ink-soft">Cuenta</dt>
          <dd className="break-words font-medium">{account?.name ?? record.account.ref ?? 'Sin identificar'}</dd>
        </dl>
        {state === 'pending' && account && alternatives.length ? (
          <DetailDialog
            title="Cambiar cuenta de este registro"
            trigger="Cambiar cuenta de este registro"
            className={buttonStyles()}
          >
            {accountForm}
          </DetailDialog>
        ) : null}
      </div>
      {record.entryId || state === 'linked' || state === 'dismissed' ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {record.entryId ? (
            <Link href={`/movimientos/${record.entryId}`} className={buttonStyles()}>
              Ver el movimiento
            </Link>
          ) : null}
          {state === 'linked' || state === 'dismissed' ? (
            <ActionForm action={actions.reopenImport} submitLabel="Volver a revisar" variant="secondary">
              {hidden(record.id)}
            </ActionForm>
          ) : null}
        </div>
      ) : null}
    </SectionPanel>
  )

  if (state !== 'pending') return header

  if (!account) {
    return (
      <div className="stack">
        {header}
        <SectionPanel title="Asignar cuenta" icon={Wallet}>
          {accountForm}
        </SectionPanel>
      </div>
    )
  }

  if (content.type === 'statement') {
    const { statement } = content
    return (
      <div className="stack">
        {header}
        <SectionPanel title="Revisar estado de cuenta" icon={ClipboardCheck}>
          <p className="mb-4 text-sm">
            Vence el {formatFullDay(statement.dueOn)}.
            {statement.minimum ? (
              <>
                {' '}
                Mínimo <Amount value={statement.minimum} />.
              </>
            ) : null}
          </p>
          <ActionForm
            action={actions.saveStatement}
            submitLabel="Guardar estado de cuenta"
            secondaryAction={<Dismiss recordId={record.id} />}
          >
            {hidden(record.id)}
          </ActionForm>
        </SectionPanel>
      </div>
    )
  }

  if (!proposal) {
    return (
      <div className="stack">
        {header}
        <Notice title="Aún no se puede revisar">Resuelve primero los registros más antiguos.</Notice>
      </div>
    )
  }

  const { movement } = content
  const kinds = kindsFor(
    movement.direction,
    basis.accounts.find(({ accountId }) => accountId === account.id)?.productKind ?? 'cash',
  )
  const proposed = kindOf(proposal.operation)
  const kind =
    kinds.find((candidate) => candidate === chosen) ??
    (proposed && kinds.includes(proposed) ? proposed : (kinds[0] as Kind))
  // `before_opening` puede venir de la otra cuenta del traspaso: entonces aún se puede registrar de otra forma.
  const opened = basis.accounts.find(({ accountId }) => accountId === account.id)?.openedOn ?? movement.postedOn
  const blocked =
    movement.postedOn < opened ||
    proposal.blockers.some((blocker) => blocker === 'account_closed' || blocker === 'operation_unsupported')

  return (
    <div className="stack">
      {header}
      {proposal.blockers.length ? (
        <Notice title="Observaciones del aviso" tone="warning">
          {proposal.blockers.map((blocker) => (
            <p key={blocker}>{BLOCKER_LABEL[blocker]}</p>
          ))}
          {blocked ? (
            <div className="mt-3">
              <Dismiss recordId={record.id} />
            </div>
          ) : null}
        </Notice>
      ) : null}
      {proposal.duplicates.length ? (
        <p className="mb-3 text-sm">
          Otro documento trae lo mismo:{' '}
          {proposal.duplicates.map((id, index) => (
            <Link key={id} href={`/automatizacion/revisar/${id}`} className="mr-2 underline underline-offset-4">
              ver el {index + 1}
            </Link>
          ))}
          Confirma uno y descarta o vincula el otro.
        </p>
      ) : null}
      <Matches record={record} proposal={proposal} basis={basis} accounts={accounts} />
      {blocked ? null : (
        <SectionPanel title={proposal.matches.length ? 'O regístralo como nuevo' : 'Registrar'} icon={ClipboardCheck}>
          {kinds.length > 1 ? (
            <nav aria-label="Tipo de movimiento" className="mb-4 flex flex-wrap gap-2">
              {kinds.map((candidate) => (
                <Link
                  key={candidate}
                  href={`/automatizacion/revisar/${record.id}?tipo=${candidate}`}
                  aria-current={candidate === kind ? 'true' : undefined}
                  className={`flex min-h-11 items-center rounded-md px-3 text-sm ${candidate === kind ? 'bg-mint font-medium' : 'text-ink-soft'}`}
                >
                  {KINDS[candidate].label}
                </Link>
              ))}
            </nav>
          ) : null}
          <Confirm {...props} movement={movement} proposal={proposal} kind={kind} />
        </SectionPanel>
      )}
    </div>
  )
}
