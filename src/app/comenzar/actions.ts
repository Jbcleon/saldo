'use server'

import { redirect } from 'next/navigation'
import type { FormState } from '@/components/forms/state'
import { UNIT_CODES, UNITS, type UnitCode } from '@/contracts'
import { requireFinancialDeployment } from '@/infrastructure/deployment'
import { signedActionClient } from '../_auth/action-client'

export async function initializeSpace(_previous: FormState, form: FormData): Promise<FormState> {
  requireFinancialDeployment(process.env)
  const client = await signedActionClient()
  const { data: level, error } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (error || !level) return { status: 'error', message: 'No fue posible comprobar la seguridad de tu sesión.' }
  if (level.currentLevel !== 'aal2') redirect(level.nextLevel === 'aal2' ? '/verificar' : '/seguridad')
  const base = form.get('baseUnit')
  if (typeof base !== 'string' || !UNIT_CODES.includes(base as UnitCode) || UNITS[base as UnitCode].kind !== 'currency')
    return { status: 'error', message: 'Elige una moneda principal válida.' }
  const result = await client.rpc('initialize_space', {
    request: { baseUnit: base, initialCategories: form.get('initialCategories') === 'on' },
  })
  if (result.error)
    return { status: 'error', message: 'No fue posible iniciar el espacio. Recarga e inténtalo nuevamente.' }
  redirect('/comenzar?paso=cuentas')
}
