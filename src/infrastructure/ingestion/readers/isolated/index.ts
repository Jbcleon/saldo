import { Worker } from 'node:worker_threads'
import type { DocumentContent, DocumentReader } from '@/application/ingestion/adapters'
import { ok, type Result } from '@/contracts'
import type { Reason } from '../limits'
import { startsWith } from '../text'
import { unreadable } from '../unreadable'

/** Formatos que interpreta una biblioteca grande. Un archivo pequeño puede pedirle un trabajo enorme. */
export type IsolatedFormat = 'xls' | 'xlsx' | 'pdf'

/** Un documento real tarda una fracción de segundo. */
const BUDGET = { milliseconds: 15_000, heapMb: 256, externalBytes: 256 * 1024 * 1024, checkEvery: 100 }

/**
 * Lee en un hilo aparte que se puede cortar desde fuera: un plazo en el mismo hilo no se cumpliría mientras la biblioteca
 * trabaja. El hilo no recibe las variables de entorno y lo que escriba la biblioteca se descarta.
 */
export function readIsolated(
  format: IsolatedFormat,
  bytes: Uint8Array,
  budget: typeof BUDGET = BUDGET,
  password?: string,
): Promise<Result<DocumentContent>> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      ...{
        workerData: { format, bytes, password: format === 'pdf' ? password : undefined },
        env: {},
        execArgv: [],
        stdout: true,
        stderr: true,
      },
      resourceLimits: { maxOldGenerationSizeMb: budget.heapMb },
    })
    const finish = (result: DocumentContent | Reason) => {
      clearTimeout(deadline)
      clearInterval(memory)
      void worker.terminate()
      resolve(typeof result === 'string' ? unreadable(format, result) : ok(result))
    }
    const deadline = setTimeout(finish, budget.milliseconds, 'limits')
    // El tope del hilo cuenta solo los objetos, no lo que se descomprime.
    const memory = setInterval(() => {
      worker.getHeapStatistics().then(
        ({ external_memory }) => external_memory > budget.externalBytes && finish('limits'),
        () => {},
      )
    }, budget.checkEvery)
    worker.once('message', finish)
    worker.once('error', (error: NodeJS.ErrnoException) =>
      finish(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'limits' : 'damaged'),
    )
    worker.once('exit', () => finish('damaged'))
  })
}

const SIGNATURES: Readonly<Record<IsolatedFormat, readonly number[]>> = {
  xls: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  xlsx: [0x50, 0x4b, 0x03, 0x04],
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
}

const readerOf = (format: IsolatedFormat): DocumentReader => ({
  format,
  matches: (bytes) => startsWith(bytes, SIGNATURES[format]),
  read: (bytes, options) => readIsolated(format, bytes, BUDGET, options?.password),
})
export const xlsReader = readerOf('xls')
export const xlsxReader = readerOf('xlsx')
export const pdfReader = readerOf('pdf')
