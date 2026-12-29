import './dialog-presentation'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { confirmImport, uploadDocument } from '@/app/_forms/imports'
import { submit } from '@/app/_forms/submit'
import { Review, type ReviewProps } from '@/app/automatizacion/revisar/[id]/view'
import { Automation } from '@/app/automatizacion/view'
import { readImports } from '@/application/ingestion/review'
import type { SaldoSession } from '@/application/ports'
import { ok } from '@/contracts'
import { INSTITUTION_PROFILES } from '@/infrastructure/ingestion/catalog'
import { accountRows, workbook } from '../../../scripts/ingestion/documents'
import { expectOk, idOf } from '../domain/support'
import { accountOf, clp, MemoryStore, planningOf } from '../ingestion/support'

const named = [
  { id: idOf('bank'), name: 'Corriente de prueba', unit: 'CLP', productKind: 'checking', status: 'open' },
  { id: idOf('savings'), name: 'Ahorro de prueba', unit: 'CLP', productKind: 'savings', status: 'open' },
]

function app() {
  const store = new MemoryStore([accountOf('bank'), accountOf('savings')])
  const session = {
    ...store,
    reader: { ...store.reader, accounts: async () => ok(named) },
    reviews: {},
    categories: { list: async () => ok([]) },
    cards: {},
    planning: { basis: async () => ok(planningOf()) },
  } as unknown as SaldoSession
  return { store, session }
}

const file = () =>
  new File(
    [
      new Uint8Array(
        workbook(
          {
            a: accountRows({
              issuedOn: '2026-01-10',
              account: '0012340099',
              opening: 500_000,
              movements: [{ on: '2026-01-06', description: 'Compra Comercio Ficticio', amount: -10_000 }],
            }),
          },
          'xls',
        ),
      ),
    ],
    'cartola.xls',
  )

const formOf = (entries: Record<string, string | Blob>) => {
  const form = new FormData()
  for (const [name, value] of Object.entries(entries)) form.set(name, value)
  return form
}

async function loaded() {
  const context = app()
  const form = formOf({ file: file(), account: idOf('bank') })
  const state = await uploadDocument(context.session, form)
  expect(state.form.status).toBe('done')
  return context
}

async function reviewProps(context: ReturnType<typeof app>, chosen = ''): Promise<ReviewProps> {
  const imports = expectOk(await readImports(context.session))
  const record = imports.basis.pending[0]
  if (!record) throw new Error('sin pendientes')
  return {
    record,
    proposal: imports.proposals[0] ?? null,
    basis: imports.basis,
    accounts: named,
    categories: [],
    chosen,
  }
}

describe('Automatización', () => {
  it('muestra el contenido antes de guardar y dice en qué se basa el formato', async () => {
    const { session, store } = app()
    const state = await uploadDocument(session, formOf({ file: file(), intent: 'revisar' }))
    expect(state.preview).toMatchObject({
      institution: 'Banco de Chile',
      evidence: 'third_party',
      sections: [{ ref: '0099', unit: 'CLP', movements: 1 }],
    })
    expect(state.preview?.sections[0]?.accounts.map(({ name }) => name)).toContain('Corriente de prueba')
    expect(store.records).toHaveLength(0)
  })

  it('importar deja el movimiento pendiente, sin escribir en el ledger', async () => {
    const context = await loaded()
    expect(context.store.entries).toHaveLength(0)
    const { basis } = await reviewProps(context)
    const html = renderToStaticMarkup(
      createElement(Automation, { basis, institutions: INSTITUTION_PROFILES, accounts: named, categories: [] }),
    )
    expect(html).toContain('Por confirmar (1)')
    expect(html).not.toContain('Revisar en lote')
    const withBatch = renderToStaticMarkup(
      createElement(Automation, {
        basis,
        institutions: INSTITUTION_PROFILES,
        accounts: named,
        categories: [],
        canReviewBatch: true,
      }),
    )
    expect(withBatch).toContain('Revisar en lote')

    expect(html).toContain('Compra Comercio Ficticio')
    expect(html).toContain('sin comprobar con un documento real')
  })

  it('confirma lo corregido una sola vez, aunque se repita', async () => {
    const context = await loaded()
    const { record } = await reviewProps(context)
    const form = formOf({
      ...{ recordId: record.id, kind: 'gasto', reference: 'r1', amount: '9.500' },
      ...{ occurredOn: '2026-01-06', postedOn: '2026-01-06', description: 'Corregida' },
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await submit(context.session, form, confirmImport)).toMatchObject({ status: 'done' })
    }
    expect(context.store.entries).toHaveLength(1)
    expect(context.store.entries[0]).toMatchObject({ description: 'Corregida' })
  })

  it('ofrece vincular lo que ya estaba registrado a mano y distingue su origen', async () => {
    const context = await loaded()
    context.store.existing('bank', clp(-10_000), '2026-01-06', 'Compra anotada a mano')
    const html = renderToStaticMarkup(createElement(Review, await reviewProps(context)))
    expect(html).toContain('Compra anotada a mano')
    expect(html).toContain('Registrado a mano')
    expect(html).toContain('Vincular con este movimiento')
  })

  it('pide la otra cuenta al registrarlo como transferencia', async () => {
    const context = await loaded()
    const html = renderToStaticMarkup(createElement(Review, await reviewProps(context, 'transferencia')))
    expect(html).toContain('Hacia')
    expect(html).toContain('Ahorro de prueba')
    expect(html).not.toContain('>Categoría<')
  })

  it('pide la porción original y su respaldo al confirmar una devolución', async () => {
    const context = await loaded()
    const props = await reviewProps(context, 'devolucion')
    if (props.record.content.type !== 'movement') throw new Error('sin movimiento')
    props.record.content.movement.direction = 'in'
    const html = renderToStaticMarkup(createElement(Review, props))
    expect(html).toContain('Parte de la compra devuelta (CLP)')
    expect(html).toMatch(/<input(?=[^>]*name="portionAmount")(?=[^>]*required="")[^>]*>/)
    expect(html).toContain('Respaldo de esa parte')
    expect(html).toContain('name="portionReference"')
  })

  it('avisa lo que no se agregó por estar ya recibido y lo anterior al saldo inicial', async () => {
    const context = await loaded()
    const repeated = new File([await file().arrayBuffer(), ' '], 'otra.xls')
    const again = await uploadDocument(context.session, formOf({ file: repeated, account: idOf('bank') }))
    expect(again.form).toMatchObject({ message: expect.stringContaining('1 no se agregaron') })

    const [bank] = context.store.accounts
    if (bank) context.store.accounts[0] = { ...bank, openedOn: '2026-01-07' }
    const html = renderToStaticMarkup(createElement(Review, await reviewProps(context)))
    expect(html).toContain('saldo inicial')
    expect(html).not.toContain('Confirmar gasto')
  })

  it('rechaza un archivo vacío sin leer nada', async () => {
    const { session } = app()
    await expect(uploadDocument(session, formOf({ file: new File([], 'x.csv') }))).rejects.toThrow('Elige un archivo')
  })
})
