import { type Money, money, UNITS, type UnitCode } from '@/contracts'

const AMOUNT = /^(-)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/

/** Texto es-CL (`1.234,50`) a unidades menores, sin pasar por `number`. `null` si no es un importe de la unidad. */
export function parseAmount(text: string, unit: UnitCode): Money | null {
  const match = AMOUNT.exec(text.trim())
  if (!match) return null
  const [, sign, integer = '', decimals = ''] = match
  const { scale } = UNITS[unit]
  if (decimals.length > scale) return null
  const minor = BigInt(`${integer.replaceAll('.', '')}${decimals.padEnd(scale, '0')}`)
  try {
    return money(unit, sign ? -minor : minor)
  } catch {
    return null
  }
}

/** Tasa escrita en es-CL (`950,5`) como decimal del contrato. */
export function parseRate(text: string): string | null {
  const match = AMOUNT.exec(text.trim())
  if (!match || match[1]) return null
  const [, , integer = '', decimals] = match
  const whole = integer.replaceAll('.', '').replace(/^0+(?=\d)/, '')
  const rate = decimals ? `${whole}.${decimals}` : whole
  return /[1-9]/.test(rate) ? rate : null
}

/** Fecha civil de hoy en Chile. */
export const todayInChile = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(now)
