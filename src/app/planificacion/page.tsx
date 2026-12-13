import type { Metadata } from 'next'
import { Unavailable } from '@/components/ui/unavailable'

export const metadata: Metadata = { title: 'Planificación' }

export default function PlanningPage() {
  return (
    <Unavailable
      title="Planificación"
      planned={[
        'Ver el calendario de ingresos y obligaciones.',
        'Definir presupuestos por categoría.',
        'Comparar pagar al contado, en cuotas o más adelante.',
      ]}
    />
  )
}
