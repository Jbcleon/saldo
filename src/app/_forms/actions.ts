'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { getSession } from '../_data/reader'
import * as imports from './imports'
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
export const recordBalanceCut: Action = async (_, form) => run(handlers.recordBalanceCut, form)
export const recordOpening: Action = async (_, form) => run(handlers.recordOpening, form)
export const deleteIsolatedAccount: Action = async (_, form) => {
  const state = await run(handlers.deleteIsolatedAccount, form)
  if (state.status === 'done') redirect('/cuentas')
  return state
}
export const closeAccount: Action = async (_, form) => run(handlers.closeAccount, form)
export const reverseEntry: Action = async (_, form) => run(handlers.reverseEntry, form)
export const classifyEntry: Action = async (_, form) => run(handlers.classifyEntry, form)
export const classifyStatementExpense: Action = async (_, form) => run(handlers.classifyStatementExpense, form)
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
export const confirmImport: Action = async (_, form) => run(imports.confirmImport, form)
export const linkImport: Action = async (_, form) => run(imports.linkImport, form)
export const assignImport: Action = async (_, form) => run(imports.assignImport, form)
export const changeSourceAccount: Action = async (_, form) => run(imports.changeSourceAccount, form)
export const dismissImport: Action = async (_, form) => run(imports.dismissImport, form)
export const reopenImport: Action = async (_, form) => run(imports.reopenImport, form)
export const saveStatement: Action = async (_, form) => run(imports.saveStatement, form)
export const syncMailbox: Action = async (_, form) => run(imports.syncMailbox, form)
export const toggleRule: Action = async (_, form) => run(imports.toggleRule, form)

export async function uploadDocument(_: imports.UploadState, form: FormData): Promise<imports.UploadState> {
  const app = getSession()
  const idle = (message: string, status: 'error' | 'unknown'): imports.UploadState => ({
    form: { status, message },
    preview: null,
  })
  if (!app) return idle('La demostración es de solo lectura.', 'error')
  try {
    const state = await imports.uploadDocument(app, form)
    if (state.form.status !== 'idle') revalidatePath('/', 'layout')
    return state
  } catch (error) {
    return error instanceof handlers.Invalid
      ? idle(error.message, 'error')
      : idle('No sabemos si se guardó. Puedes volver a cargar el mismo archivo sin duplicarlo.', 'unknown')
  }
}
