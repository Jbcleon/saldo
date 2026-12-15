import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { InstantSchema } from '@/contracts'
import { SimulatedMailbox } from '../ingestion/mail/simulated'

/** Donde `pnpm db:local --escenario` deja los documentos y los correos ficticios. Está fuera de Git. */
export const SAMPLES_FOLDER = 'data/importacion'
export const MAILBOX_FILE = `${SAMPLES_FOLDER}/correos.json`

const MailsSchema = z.array(
  z.strictObject({
    ...{ id: z.string().min(1), from: z.string(), authenticated: z.boolean(), subject: z.string() },
    ...{ receivedAt: InstantSchema, text: z.string() },
  }),
)

/**
 * El buzón ficticio del modo local, o `null` si todavía no se preparó. El archivo es todo su estado: para simular que llega
 * un correo basta con agregarlo al final.
 */
export async function openLocalMailbox(path = MAILBOX_FILE): Promise<SimulatedMailbox | null> {
  try {
    return new SimulatedMailbox(MailsSchema.parse(JSON.parse(await readFile(path, 'utf8'))))
  } catch {
    return null
  }
}
