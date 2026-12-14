import type { Institution, MailMessage, SourceAdapter, SourceDocument } from '@/application/ingestion/adapters'
import { fail, InstitutionIdSchema, ok, SourceIdSchema, type SourceMovement } from '@/contracts'

/*
 * Una institución que no existe. No es parte del producto: demuestra que agregar una solo requiere escribir sus adaptadores
 * y registrarla. Su formato es deliberadamente distinto de los demás, con importes en dólares y signo en una sola columna.
 */

const ID = 'cooperativa-ficticia'
const empty = { period: null, opening: null, closing: null, statement: null }

const movementOf = (on: string, text: string, cents: number, locator: string): SourceMovement => ({
  ...{ externalId: null, occurredOn: on, postedOn: on, direction: cents < 0 ? 'out' : 'in', original: null },
  amount: { unit: 'USD', scale: 2, minor: String(Math.abs(cents)) },
  ...{ description: text, nature: cents < 0 ? 'purchase' : 'deposit', installment: null, locator },
})

const ledgerExport: SourceAdapter<SourceDocument> = {
  profile: {
    ...{ id: SourceIdSchema.parse(`${ID}.exportacion`), channel: 'file', label: 'Exportación', formats: ['csv'] },
    ...{ products: ['checking', 'demand'], provides: ['movements'], evidence: 'synthetic' },
  },
  version: 1,
  recognizes: ({ content }) =>
    content.kind === 'table' && content.sheets[0]?.rows[0]?.[0]?.value === 'COOPERATIVA FICTICIA' ? 'certain' : null,
  parse: ({ content }) => {
    if (content.kind !== 'table') return fail('format_unrecognized')
    const rows = content.sheets[0]?.rows.slice(1) ?? []
    return ok({
      issuedOn: null,
      sections: [
        {
          ...{ account: { ref: '7', unit: 'USD', products: ['checking', 'demand'] }, ...empty },
          movements: rows.map(([on, text, cents], index) =>
            movementOf(on?.value ?? '', text?.value ?? '', Number(cents?.value), `Línea ${index + 2}`),
          ),
        },
      ],
      notices: [],
    })
  },
}

const alert: SourceAdapter<MailMessage> = {
  profile: {
    ...{ id: SourceIdSchema.parse(`${ID}.alertas`), channel: 'email', label: 'Alertas', formats: [] },
    ...{ products: ['checking', 'demand'], provides: ['movements'], evidence: 'synthetic' },
  },
  version: 1,
  recognizes: ({ from, authenticated }) => (authenticated && from === 'alertas@example.org' ? 'certain' : null),
  parse: ({ text }) => {
    const [on = '', description = '', cents = ''] = text.split('|')
    const movements = [movementOf(on, description, Number(cents), 'Mensaje')]
    return ok({
      issuedOn: null,
      sections: [{ account: { ref: '7', unit: 'USD', products: ['checking', 'demand'] }, ...empty, movements }],
      notices: [],
    })
  },
}

export const fictionalCooperative: Institution = {
  id: InstitutionIdSchema.parse(ID),
  name: 'Cooperativa Ficticia',
  documents: [ledgerExport],
  mails: [alert],
}
