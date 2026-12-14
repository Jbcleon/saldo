import { randomUUID } from 'node:crypto'
import { ActionForm } from '@/components/forms/action-form'
import { Select } from '@/components/forms/fields'
import { Amount } from '@/components/ui/money'
import type { ClosingPayment } from '@/contracts'
import * as actions from '../../_forms/actions'

function Answer({ payment }: { payment: ClosingPayment }) {
  return (
    <ActionForm action={actions.answerClosingPayment} submitLabel="Guardar respuesta" reference={randomUUID()}>
      <input type="hidden" name="entryId" value={payment.entryId} />
      <Select label="¿El total facturado ya lo descontaba?" name="answer" required defaultValue={payment.answer ?? ''}>
        <option value="">Elegir</option>
        <option value="included">Sí, ya estaba descontado</option>
        <option value="excluded">No, paga este estado de cuenta</option>
      </Select>
    </ActionForm>
  )
}

/** Un pago hecho el día del cierre no dice por sí solo si el emisor ya lo había descontado: lo responde la persona. */
export function ClosingPayments({ payments }: { payments: readonly ClosingPayment[] }) {
  return payments.map((payment) =>
    payment.answer === null ? (
      <div key={payment.entryId} className="mt-4">
        <p className="text-negative">
          Pagaste <Amount value={payment.amount} /> el día del cierre. Mientras no respondas, se supone que el estado de
          cuenta ya lo descontaba.
        </p>
        <Answer payment={payment} />
      </div>
    ) : (
      <details key={payment.entryId} className="filter-disclosure">
        <summary>Pago del día del cierre: cambiar respuesta</summary>
        <Answer payment={payment} />
      </details>
    ),
  )
}
