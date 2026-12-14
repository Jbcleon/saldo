import {
  type Availability,
  type EndRecurrenceRequest,
  EndRecurrenceRequestSchema,
  fail,
  type GoalProgress,
  type Horizon,
  type LoanSummary,
  type OccurrenceView,
  ok,
  type PlanningBasis,
  type ResolveOccurrenceRequest,
  ResolveOccurrenceRequestSchema,
  type Result,
  type SavedGoal,
  type SavedLoanSchedule,
  type SavedPlanningHorizon,
  type SavedRecurrence,
  type SaveGoalRequest,
  SaveGoalRequestSchema,
  type SaveRecurrenceRequest,
  SaveRecurrenceRequestSchema,
  type SetGoalStatusRequest,
  SetGoalStatusRequestSchema,
  type SetLoanScheduleRequest,
  SetLoanScheduleRequestSchema,
  type SetPlanningHorizonRequest,
  SetPlanningHorizonRequestSchema,
  type SetReserveRequest,
  SetReserveRequestSchema,
  type SettleLoanInstallmentRequest,
  SettleLoanInstallmentRequestSchema,
} from '@/contracts'
import { goalProgress, loanSummary, occurrenceViews } from '@/domain/planning'
import { availabilityFrom } from './availability'
import { type Clock, rejectFuture } from './dates'
import type { PlanningStore } from './ports'

type Store<K extends keyof PlanningStore> = { planning: Pick<PlanningStore, K> }

/** Un esquema de `src/contracts`, sin depender aquí de la biblioteca que lo implementa. */
type Parser<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } }

const send = async <T, R>(schema: Parser<T>, command: T, save: (request: T) => Promise<Result<R>>) => {
  const parsed = schema.safeParse(command)
  return parsed.success ? save(parsed.data) : fail('invalid_input')
}

export type Planning = {
  basis: PlanningBasis
  availability: Availability
  /** Hasta el mismo día que `availability`, más todo lo que falta resolver. */
  occurrences: OccurrenceView[]
  loans: LoanSummary[]
  goals: GoalProgress[]
}

function all<T>(results: readonly Result<T>[]): Result<T[]> {
  const values: T[] = []
  for (const result of results) {
    if (!result.ok) return result
    values.push(result.value)
  }
  return ok(values)
}

/** Todo lo que muestra la planificación, de una sola lectura. Sin `horizon` usa el que eligió la persona. */
export async function readPlanning(horizon: Horizon | null, { planning }: Store<'basis'>): Promise<Result<Planning>> {
  const read = await planning.basis()
  if (!read.ok) return read
  const basis = read.value
  const { today } = basis.overview
  const availability = availabilityFrom(basis, horizon ?? basis.horizon)
  if (!availability.ok) return availability
  const loans = all(basis.loans.map((loan) => loanSummary(loan, today, basis.movements)))
  if (!loans.ok) return loans
  const goals = all(basis.goals.map((goal) => goalProgress(goal, basis.overview)))
  if (!goals.ok) return goals
  const occurrences = occurrenceViews(basis.recurrences, basis.movements, today, availability.value.until)
  return ok({ basis, availability: availability.value, occurrences, loans: loans.value, goals: goals.value })
}

export const setPlanningHorizon = (
  command: SetPlanningHorizonRequest,
  { planning }: Store<'setHorizon'>,
): Promise<Result<SavedPlanningHorizon>> =>
  send(SetPlanningHorizonRequestSchema, command, (request) => planning.setHorizon(request))

/** Crea una recurrencia o cambia sus condiciones desde una fecha. No registra ningún movimiento. */
export const saveRecurrence = (
  command: SaveRecurrenceRequest,
  { planning }: Store<'saveRecurrence'>,
): Promise<Result<SavedRecurrence>> =>
  send(SaveRecurrenceRequestSchema, command, (request) => planning.saveRecurrence(request))

export const endRecurrence = (
  command: EndRecurrenceRequest,
  { planning }: Store<'endRecurrence'>,
): Promise<Result<SavedRecurrence>> =>
  send(EndRecurrenceRequestSchema, command, (request) => planning.endRecurrence(request))

/** Vincula una ocurrencia con su movimiento ya registrado, confirma su fecha e importe, la omite o la deja otra vez pendiente. */
export const resolveOccurrence = (
  command: ResolveOccurrenceRequest,
  { planning }: Store<'resolveOccurrence'>,
): Promise<Result<SavedRecurrence>> =>
  send(ResolveOccurrenceRequestSchema, command, (request) => planning.resolveOccurrence(request))

/** Guarda lo que informó el acreedor. No cambia la deuda. */
export const setLoanSchedule = async (
  command: SetLoanScheduleRequest,
  { planning }: Store<'setLoanSchedule'>,
  now: Clock = () => new Date(),
): Promise<Result<SavedLoanSchedule>> =>
  send(
    SetLoanScheduleRequestSchema,
    command,
    async (request) => rejectFuture([request.asOf], now) ?? planning.setLoanSchedule(request),
  )

export const settleLoanInstallment = (
  command: SettleLoanInstallmentRequest,
  { planning }: Store<'settleLoanInstallment'>,
): Promise<Result<SavedLoanSchedule>> =>
  send(SettleLoanInstallmentRequestSchema, command, (request) => planning.settleLoanInstallment(request))

export const saveGoal = (command: SaveGoalRequest, { planning }: Store<'saveGoal'>): Promise<Result<SavedGoal>> =>
  send(SaveGoalRequestSchema, command, (request) => planning.saveGoal(request))

/** Completa, cancela o reactiva una meta. Al completarla o cancelarla, el dinero apartado vuelve a estar libre. */
export const setGoalStatus = (
  command: SetGoalStatusRequest,
  { planning }: Store<'setGoalStatus'>,
): Promise<Result<SavedGoal>> => send(SetGoalStatusRequestSchema, command, (request) => planning.setGoalStatus(request))

/** Fija el total apartado de una cuenta para una meta. Es seguro repetirlo: no suma. */
export const setReserve = (command: SetReserveRequest, { planning }: Store<'setReserve'>): Promise<Result<SavedGoal>> =>
  send(SetReserveRequestSchema, command, (request) => planning.setReserve(request))
