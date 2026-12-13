import type { Metadata } from 'next'
import { Unavailable } from '@/components/ui/unavailable'

export const metadata: Metadata = { title: 'Metas' }

export default function GoalsPage() {
  return (
    <Unavailable
      title="Metas"
      planned={['Reservar dinero para una meta sin contarlo dos veces.', 'Seguir aportes y progreso.']}
    />
  )
}
