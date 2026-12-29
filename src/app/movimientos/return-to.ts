export const expenseCategoryAnchor = (unit: string, category: string) => `gasto-${unit}-${category}`

/** Solo destinos internos de lectura, también cuando se abre el detalle desde un vínculo externo. */
export function movementReturn(raw: string | undefined) {
  const fallback = { href: '/movimientos', label: 'Volver a Movimientos' }
  if (!raw || raw.length > 2048 || !/^\/(movimientos|planificacion)(?:[?#]|$)/.test(raw)) return fallback
  const target = new URL(raw, 'https://saldo.invalid')
  if (target.pathname === '/planificacion') {
    const unit = target.searchParams.get('moneda')
    const category = target.searchParams.get('categoria')
    const anchor =
      unit && /^[A-Z]{3}$/.test(unit) && category && /^(sin-categoria|[a-f0-9-]{36})$/i.test(category)
        ? expenseCategoryAnchor(unit, category)
        : 'gastos'
    return { href: `${target.pathname}${target.search}#${anchor}`, label: 'Volver a Gastos por categoría' }
  }
  if (target.pathname === '/movimientos') return { href: `${target.pathname}${target.search}`, label: fallback.label }
  return fallback
}
