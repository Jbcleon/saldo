/**
 * Unidades monetarias admitidas. `scale` es la cantidad de decimales de la unidad menor (ISO 4217).
 * CLF es la UF: una unidad reajustable, no una moneda de pago.
 * Agregar una unidad es agregar una fila; cambiar la escala de una existente exige una migración de datos.
 */
export const UNITS = {
  CLP: { scale: 0, kind: 'currency' },
  CLF: { scale: 4, kind: 'index' },
  USD: { scale: 2, kind: 'currency' },
  EUR: { scale: 2, kind: 'currency' },
  GBP: { scale: 2, kind: 'currency' },
  BRL: { scale: 2, kind: 'currency' },
  ARS: { scale: 2, kind: 'currency' },
  PEN: { scale: 2, kind: 'currency' },
  JPY: { scale: 0, kind: 'currency' },
} as const satisfies Record<string, { scale: number; kind: 'currency' | 'index' }>

export type UnitCode = keyof typeof UNITS
export const UNIT_CODES = Object.keys(UNITS) as [UnitCode, ...UnitCode[]]
