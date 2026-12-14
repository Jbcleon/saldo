'use server'

import { revalidatePath } from 'next/cache'
import type { FormState } from '@/components/forms/state'
import { getSession } from '../_data/reader'
import * as handlers from './submit'

async function run(handler: handlers.Handler, form: FormData): Promise<FormState> {
  const state = await handlers.submit(getSession(), form, handler)
  // Tras un resultado incierto también se vuelve a leer: la pantalla debe mostrar lo que quedó guardado.
  if (state.status === 'done' || state.status === 'unknown') revalidatePath('/', 'layout')
  return state
}

type Action = (previous: FormState, form: FormData) => Promise<FormState>

export const createOperation: Action = async (_, form) => run(handlers.createOperation, form)
export const openAccount: Action = async (_, form) => run(handlers.openAccount, form)
export const recordOpening: Action = async (_, form) => run(handlers.recordOpening, form)
export const closeAccount: Action = async (_, form) => run(handlers.closeAccount, form)
export const reverseEntry: Action = async (_, form) => run(handlers.reverseEntry, form)
export const classifyEntry: Action = async (_, form) => run(handlers.classifyEntry, form)
export const createCategory: Action = async (_, form) => run(handlers.createCategory, form)
export const renameCategory: Action = async (_, form) => run(handlers.renameCategory, form)
export const archiveCategory: Action = async (_, form) => run(handlers.archiveCategory, form)
export const dismissReview: Action = async (_, form) => run(handlers.dismissReview, form)
export const confirmReview: Action = async (_, form) => run(handlers.confirmReview, form)
export const setCardTerms: Action = async (_, form) => run(handlers.setCardTerms, form)
export const recordStatement: Action = async (_, form) => run(handlers.recordStatement, form)
export const setInstallmentPlan: Action = async (_, form) => run(handlers.setInstallmentPlan, form)
export const saveGoal: Action = async (_, form) => run(handlers.saveGoal, form)
export const setReserve: Action = async (_, form) => run(handlers.setReserve, form)
export const saveRecurrence: Action = async (_, form) => run(handlers.saveRecurrence, form)
export const endRecurrence: Action = async (_, form) => run(handlers.endRecurrence, form)
export const resolveOccurrence: Action = async (_, form) => run(handlers.resolveOccurrence, form)
export const setLoanSchedule: Action = async (_, form) => run(handlers.setLoanSchedule, form)
export const settleLoanInstallment: Action = async (_, form) => run(handlers.settleLoanInstallment, form)
export const payLoanInstallment: Action = async (_, form) => run(handlers.payLoanInstallment, form)
export const setGoalStatus: Action = async (_, form) => run(handlers.setGoalStatus, form)
export const answerClosingPayment: Action = async (_, form) => run(handlers.answerClosingPayment, form)
