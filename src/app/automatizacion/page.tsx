import type { Metadata } from 'next'
import { Unavailable } from '@/components/ui/unavailable'

export const metadata: Metadata = { title: 'Automatización' }

export default function AutomationPage() {
  return (
    <Unavailable
      title="Automatización"
      meanwhile="No hay ninguna fuente conectada. Saldo no lee tu correo ni tus cuentas."
      planned={[
        'Importar cartolas y revisarlas antes de guardarlas.',
        'Conectar fuentes con tu permiso y revocarlas cuando quieras.',
        'Resolver conflictos y definir reglas.',
      ]}
    />
  )
}
