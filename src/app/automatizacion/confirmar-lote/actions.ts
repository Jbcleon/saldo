'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { BATCH_SIZE, readyPurchases } from '@/application/ingestion/batch-review'
import { confirmRecord, readImports } from '@/application/ingestion/review'
import type { FormState } from '@/components/forms/state'
import { getSession } from '../../_data/reader'
import { type Handler, Invalid, parsed, submit, text } from '../../_forms/submit'
import { reviewKey } from './review-key'

const Selection = z
  .array(z.string().regex(/^[a-f0-9]{64}$/))
  .min(1)
  .max(BATCH_SIZE)
const BATCH_MS = 18_000

const confirmSelection: Handler = async (app, form) => {
  if (text(form, 'confirm') !== 'yes') throw new Invalid('Confirma que revisaste las compras del lote.')
  const keys = new Set(parsed(Selection, form.getAll('selection')))
  const started = Date.now()
  let initial = await readImports(app)
  if (!initial.ok) return { status: 'error', message: 'No pudimos leer las propuestas. No se confirmó ninguna compra.' }

  let posted = 0
  let classifiedPending = 0
  for (const key of keys) {
    if (!initial.ok || Date.now() - started > BATCH_MS) break
    const proposal = readyPurchases(initial.value.basis, initial.value.proposals).find(
      (item) => reviewKey(item) === key,
    )
    if (!proposal) continue
    const result = await confirmRecord(proposal, app)
    if (!result.ok && result.error.code === 'unavailable') {
      return {
        status: 'unknown',
        message: `Se verificaron ${posted} compras registradas. El último intento no respondió. Puedes reintentar sin duplicarlas.`,
      }
    }
    if (result.ok && result.value.state === 'posted') {
      if (result.value.posted.outcome === 'created') posted++
      if (result.value.classification && !result.value.classification.ok) classifiedPending++
    }
    initial = await readImports(app)
  }
  const remaining = keys.size - posted
  return {
    status: 'done',
    message: [
      `${posted} de ${keys.size} compras registradas.`,
      remaining > 0 ? 'Las demás ya estaban resueltas, cambiaron o quedaron sin confirmar.' : '',
      classifiedPending > 0 ? `${classifiedPending} quedaron registradas con la categoría pendiente.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    href: '/movimientos',
    linkLabel: 'Ver movimientos',
  }
}

export async function confirmBatch(_: FormState, form: FormData): Promise<FormState> {
  const state = await submit(getSession(), form, confirmSelection)
  if (state.status === 'done' || state.status === 'unknown') {
    revalidatePath('/')
    revalidatePath('/movimientos')
    revalidatePath('/automatizacion')
  }
  return state
}
