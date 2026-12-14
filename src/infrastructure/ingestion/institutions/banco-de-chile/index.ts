import type { Institution } from '@/application/ingestion/adapters'
import { InstitutionIdSchema, SourceIdSchema } from '@/contracts'
import { ofxAdapter } from '../../formats/ofx'
import { accountAdapter } from './account'
import { cardAdapter, cardStatementAdapter } from './card'
import { MAILS } from './mail'
import { BANK } from './wording'

const id = (source: string) => SourceIdSchema.parse(`banco-de-chile.${source}`)

export const bancoDeChile: Institution = {
  id: InstitutionIdSchema.parse('banco-de-chile'),
  name: 'Banco de Chile',
  documents: [
    accountAdapter({ id: id('cartola'), label: 'Cartola de cuenta', formats: ['xls'], evidence: 'third_party' }),
    accountAdapter({
      ...{ id: id('cartola-convertida'), label: 'Cartola guardada en otro formato' },
      ...{ formats: ['csv', 'xlsx'], evidence: 'synthetic' },
    }),
    accountAdapter({ id: id('cartola-pdf'), label: 'Cartola en PDF', formats: ['pdf'], evidence: 'third_party' }),
    cardAdapter({
      ...{ id: id('tarjeta'), label: 'Movimientos facturados de tarjeta' },
      ...{ formats: ['xls'], evidence: 'third_party' },
    }),
    cardAdapter({
      ...{ id: id('tarjeta-convertida'), label: 'Movimientos facturados guardados en otro formato' },
      ...{ formats: ['csv', 'xlsx'], evidence: 'synthetic' },
    }),
    cardStatementAdapter({ id: id('tarjeta-pdf'), label: 'Estado de cuenta de tarjeta', evidence: 'standard' }),
    ofxAdapter({ id: id('ofx'), label: 'Movimientos en OFX', evidence: 'standard' }, BANK),
  ],
  mails: MAILS,
}
