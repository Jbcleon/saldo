export type Flow = 'all' | 'credits' | 'debits'
export const flowOf = (value: string | undefined): Flow =>
  value === 'abonos' ? 'credits' : value === 'cargos' ? 'debits' : 'all'
export const flowValue = (flow: Flow) => (flow === 'credits' ? 'abonos' : flow === 'debits' ? 'cargos' : '')
