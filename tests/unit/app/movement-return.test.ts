import { describe, expect, it } from 'vitest'
import { movementReturn } from '@/app/movimientos/return-to'

describe('volver desde el detalle de un movimiento', () => {
  it('conserva el mes, horizonte, categoría y página, y ancla la categoría', () => {
    const url = '/planificacion?mes=2026-11&meses=1&categoria=sin-categoria&moneda=CLP&pagGastos=2'
    expect(movementReturn(`${url}#gastos`)).toEqual({
      href: `${url}#gasto-CLP-sin-categoria`,
      label: 'Volver a Gastos por categoría',
    })
  })

  it('conserva los filtros del explorador y limita el retorno a destinos internos', () => {
    expect(movementReturn('/movimientos?search=feria&pagina=2#otro').href).toBe('/movimientos?search=feria&pagina=2')
    expect(movementReturn('/planificacion?mes=2026-11#otro').href).toBe('/planificacion?mes=2026-11#gastos')
    expect(movementReturn('//example.com/planificacion').href).toBe('/movimientos')
  })
})
