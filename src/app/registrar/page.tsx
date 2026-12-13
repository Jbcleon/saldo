import type { Metadata } from 'next'
import { Unavailable } from '@/components/ui/unavailable'

export const metadata: Metadata = { title: 'Registrar o importar' }

export default function RegisterPage() {
  return (
    <Unavailable
      title="Registrar o importar"
      meanwhile="Todavía no se puede guardar nada. Esta demostración es de solo lectura."
      planned={['Registrar un gasto, ingreso o transferencia.', 'Importar una cartola con vista previa.']}
    />
  )
}
