import { randomUUID } from 'node:crypto'
import { Archive, ChevronRight, Plus, Target } from 'lucide-react'
import { ActionChoices } from '@/components/forms/action-choices'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { Bar, barsOf } from '@/components/planning/bars'
import { buttonStyles } from '@/components/ui/button'
import { Detail } from '@/components/ui/detail'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { Amount, Measured } from '@/components/ui/money'
import { Notice } from '@/components/ui/states'
import { type AccountSummary, type Goal, type GoalProgress, UNIT_CODES } from '@/contracts'
import * as actions from '../_forms/actions'

export type Covered = { value: string; label: string }

export type GoalsProps = {
  goals: readonly Goal[]
  progress: readonly GoalProgress[]
  accounts: readonly AccountSummary[]
  /** Obligaciones que una meta puede cubrir. */
  obligations: readonly Covered[]
}

/** Una reserva solo puede salir de dinero disponible o invertido, en una cuenta abierta. */
const canReserve = ({ status, productKind }: AccountSummary) =>
  status === 'open' && ['checking', 'demand', 'cash', 'savings', 'investment'].includes(productKind)

const coversValue = ({ covers }: Goal) =>
  covers === null ? '' : covers.kind === 'recurrence' ? `recurrence:${covers.recurrenceId}` : `debt:${covers.accountId}`

/** Los importes se editan como se escriben: sin símbolo y con la coma de es-CL. */
function written(money: Goal['target']) {
  if (!money) return ''
  const digits = money.minor.padStart(money.scale + 1, '0')
  return money.scale === 0 ? digits : `${digits.slice(0, -money.scale)},${digits.slice(-money.scale)}`
}

function GoalForm({ goal, obligations }: { goal?: Goal; obligations: readonly Covered[] }) {
  return (
    <ActionForm
      action={actions.saveGoal}
      submitLabel={goal ? 'Guardar cambios' : 'Crear meta'}
      reference={randomUUID()}
    >
      {goal ? <input type="hidden" name="goalId" value={goal.id} /> : null}
      <Field label="Nombre" name="name" required defaultValue={goal?.name} />
      <AmountField label="Objetivo (opcional)" name="target" defaultValue={written(goal?.target ?? null)} />
      <Select label="Moneda" name="unit" defaultValue={goal?.target?.unit ?? 'CLP'}>
        {UNIT_CODES.map((unit) => (
          <option key={unit} value={unit}>
            {unit}
          </option>
        ))}
      </Select>
      <Field label="Fecha (opcional)" name="targetOn" type="date" defaultValue={goal?.targetOn ?? ''} />
      {obligations.length > 0 ? (
        <Select
          label="Para pagar (opcional)"
          name="covers"
          hint="Así ese pago no se descuenta dos veces de lo libre."
          defaultValue={goal ? coversValue(goal) : ''}
        >
          <option value="">Nada en particular</option>
          {obligations.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </Select>
      ) : null}
    </ActionForm>
  )
}

/** Completar y cancelar liberan las reservas: cada una se confirma diciendo qué pasa con ese dinero. */
function CloseForm({ goal, status }: { goal: Goal; status: 'completed' | 'cancelled' }) {
  const verb = status === 'completed' ? 'Completar' : 'Cancelar la meta'
  return (
    <ActionForm action={actions.setGoalStatus} submitLabel={verb} variant="secondary" reference={randomUUID()}>
      <input type="hidden" name="goalId" value={goal.id} />
      <input type="hidden" name="status" value={status} />
      <p className="field-wide text-ink-soft">
        {goal.reserves.length > 0
          ? 'Lo apartado vuelve a estar libre. No se registra ningún gasto.'
          : 'No tiene dinero apartado.'}
        {goal.covers ? ' El pago que cubría se vuelve a descontar completo.' : ''}
      </p>
      <label className="check-row field-wide">
        <input type="checkbox" name="confirm" required />
        {status === 'completed' ? 'Confirmo que la di por cumplida' : 'Confirmo que dejo de juntar para esto'}
      </label>
    </ActionForm>
  )
}

function GoalCard({
  goal,
  progress,
  accounts,
  obligations,
}: {
  goal: Goal
  progress: GoalProgress | undefined
} & Pick<GoalsProps, 'accounts' | 'obligations'>) {
  const names = new Map(accounts.map(({ id, name }) => [id, name]))
  const reservable = accounts.filter(canReserve)
  const target = progress?.target ? ({ state: 'known', value: progress.target } as const) : null
  const width = progress && target ? (barsOf([target, progress.reserved])[1] ?? null) : null
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 break-words font-medium">{goal.name}</h3>
        {progress ? (
          <span className="flex flex-wrap items-baseline justify-end gap-x-1.5">
            <Measured value={progress.reserved} className="font-semibold" />
            {progress.target ? (
              <span className="text-ink-soft text-sm">
                de <Amount value={progress.target} />
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      <div className="mt-2">
        <Bar width={width === null ? null : Math.min(width, 100)} />
      </div>
      {goal.targetOn && progress?.monthly && progress.monthly.state !== 'unknown' ? (
        <p className="mt-2 flex flex-wrap items-baseline gap-2 text-ink-soft text-sm">
          Aporte mensual para llegar al {formatFullDay(goal.targetOn)}
          <Measured plain value={progress.monthly} className="font-medium text-ink" />
        </p>
      ) : null}
      <div className="goal-actions mt-2 flex flex-wrap items-center gap-x-6 gap-y-2">
        <Detail label="Ver detalle">
          <dl className="space-y-2">
            {progress?.remaining ? (
              <div className="flex justify-between gap-4">
                <dt>Falta</dt>
                <dd>
                  <Measured value={progress.remaining} />
                </dd>
              </div>
            ) : null}
            {progress?.monthly ? (
              <div className="flex justify-between gap-4">
                <dt>Aporte mensual para llegar</dt>
                <dd>
                  <Measured value={progress.monthly} />
                </dd>
              </div>
            ) : null}
            {goal.targetOn ? (
              <div className="flex justify-between gap-4">
                <dt>Fecha</dt>
                <dd>{formatFullDay(goal.targetOn)}</dd>
              </div>
            ) : null}
            {goal.reserves.map((reserve) => (
              <div key={reserve.accountId} className="flex justify-between gap-4">
                <dt className="min-w-0 break-words">Apartado en {names.get(reserve.accountId) ?? 'una cuenta'}</dt>
                <dd>
                  <Amount value={reserve.amount} />
                </dd>
              </div>
            ))}
          </dl>
        </Detail>
        <DetailDialog title={goal.name} trigger="Administrar meta" className="detail-summary">
          <ActionChoices
            choices={[
              ...(reservable.length
                ? [
                    {
                      label: 'Apartar o liberar',
                      content: (
                        <ActionForm action={actions.setReserve} submitLabel="Guardar reserva" reference={randomUUID()}>
                          <input type="hidden" name="goalId" value={goal.id} />
                          <Select label="Cuenta" name="accountId" required>
                            {reservable.map((account) => (
                              <option key={account.id} value={account.id}>
                                {account.name} ({account.unit})
                              </option>
                            ))}
                          </Select>
                          <AmountField
                            label="Total apartado en esa cuenta"
                            name="amount"
                            required
                            hint="Es el total, no un aporte. Con 0 lo liberas. No mueve tu dinero."
                          />
                        </ActionForm>
                      ),
                    },
                  ]
                : []),
              { label: 'Editar meta', content: <GoalForm goal={goal} obligations={obligations} /> },
              { label: 'Completar', content: <CloseForm goal={goal} status="completed" /> },
              { label: 'Cancelar la meta', content: <CloseForm goal={goal} status="cancelled" /> },
            ]}
          />
        </DetailDialog>
      </div>
    </li>
  )
}

function Closed({ goals }: { goals: readonly Goal[] }) {
  return (
    <DetailDialog
      title="Metas cerradas"
      trigger={
        <>
          <Archive aria-hidden="true" className="size-5 shrink-0 text-brand" />
          <span className="flex-1">Completadas y canceladas ({goals.length})</span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink-soft" />
        </>
      }
      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-rule bg-paper px-4 py-3.5 font-medium hover:bg-tint sm:px-5"
    >
      <ul className="divide-y divide-rule">
        {goals.map((goal) => (
          <li key={goal.id} className="flex flex-wrap items-center justify-between gap-4 py-3">
            <span className="min-w-0 break-words">
              {goal.name}
              <span className="block text-ink-soft">
                {goal.status === 'completed' ? 'Completada' : 'Cancelada'}
                {goal.closedOn ? ` el ${formatFullDay(goal.closedOn)}` : ''}
              </span>
            </span>
            <ActionForm
              action={actions.setGoalStatus}
              submitLabel="Reactivar"
              variant="secondary"
              reference={randomUUID()}
            >
              <input type="hidden" name="goalId" value={goal.id} />
              <input type="hidden" name="status" value="active" />
            </ActionForm>
          </li>
        ))}
      </ul>
    </DetailDialog>
  )
}

export function Goals({ goals, progress, accounts, obligations }: GoalsProps) {
  const active = goals.filter((goal) => goal.status === 'active')
  const closed = goals.filter((goal) => goal.status !== 'active')
  return (
    <div className="space-y-6">
      <section aria-labelledby="active-goals" className="rounded-xl border border-rule bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-xl border-rule border-b bg-paper px-4 py-3.5 sm:px-5">
          <h2 id="active-goals" className="flex items-center gap-3 font-medium text-lg">
            <Target aria-hidden="true" className="size-5 shrink-0 text-brand" />
            En curso
          </h2>
          <DetailDialog
            title="Nueva meta"
            trigger={
              <>
                <Plus aria-hidden="true" className="size-4" /> Crear meta
              </>
            }
            className={buttonStyles({ variant: 'primary' })}
          >
            <GoalForm obligations={obligations} />
          </DetailDialog>
        </div>
        <div className="px-4 sm:px-5">
          {active.length === 0 ? (
            <div className="py-4 sm:py-5">
              <Notice title="Todavía no tienes metas en curso">
                Crea una meta para apartar dinero. Lo apartado sigue en tus cuentas y deja de contar como libre.
              </Notice>
            </div>
          ) : (
            <ul className="divide-y divide-rule">
              {active.map((goal) => (
                <GoalCard
                  key={goal.id}
                  goal={goal}
                  progress={progress.find((item) => item.goalId === goal.id)}
                  accounts={accounts}
                  obligations={obligations}
                />
              ))}
            </ul>
          )}
        </div>
      </section>
      {closed.length > 0 ? <Closed goals={closed} /> : null}
    </div>
  )
}
