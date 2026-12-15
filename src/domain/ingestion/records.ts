import type { AccountId, ReceiveImportRequest, SourceMovement, SourceSection } from '@/contracts'
import { clip, foldText } from './text'

export type AssignedSection = { readonly section: SourceSection; readonly accountId: AccountId | null }
type Sections = ReceiveImportRequest['sections']

/**
 * Lo que identifica a un movimiento cuando la fuente no trae un identificador. Dos filas iguales del mismo documento son dos
 * hechos, así que se numeran; las mismas filas en otro documento que cubre esos días reciben los mismos números.
 */
const contentKey = ({ occurredOn, direction, amount, installment, description }: SourceMovement) =>
  [
    occurredOn,
    direction,
    `${amount.unit}${amount.minor}`,
    installment?.part === 'one' ? `${installment.number}/${installment.count}` : '',
    clip(foldText(description), 80),
  ].join('|')

/**
 * Convierte lo leído en registros con su clave. La clave incluye la cuenta: dos cuentas pueden tener movimientos idénticos.
 * `document` solo se usa en mensajes, que no siempre dicen de qué cuenta son y sí tienen un identificador propio.
 */
export function toRecords(sections: readonly AssignedSection[], document: string | null): Sections {
  const seen = new Map<string, number>()
  const numbered = (key: string) => {
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return `${key}|${count}`
  }
  return sections.map(({ section: { account, movements, statement }, accountId }) => {
    const scope = document === null ? `${accountId}` : `mensaje:${document}`
    const records: Sections[number]['records'] = movements.map((movement) => ({
      key: numbered(
        document !== null
          ? scope
          : `${scope}|${movement.externalId === null ? contentKey(movement) : `id:${movement.externalId}`}`,
      ),
      content: { type: 'movement', movement },
    }))
    if (statement !== null) {
      // Uno corregido trae otro total y es un registro nuevo: la persona decide si reemplaza al anterior.
      const key = `${scope}|estado|${statement.closingOn}|${statement.total.unit}${statement.total.minor}`
      records.push({ key: numbered(key), content: { type: 'statement', statement } })
    }
    return { account, accountId, records }
  })
}
