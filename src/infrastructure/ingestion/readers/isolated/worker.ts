import './silent.ts'
import { parentPort, workerData } from 'node:worker_threads'
import type { IsolatedFormat } from './index.ts'
import { readPdf } from './pdf.ts'
import { readWorkbook, readXlsx } from './workbook.ts'

// Corre en un hilo propio, que también arranca Node sin compilar: las importaciones llevan su extensión y no usan alias.

const { format, bytes, password } = workerData as { format: IsolatedFormat; bytes: Uint8Array; password?: string }
parentPort?.postMessage(
  format === 'pdf' ? await readPdf(bytes, password) : await { xls: readWorkbook, xlsx: readXlsx }[format](bytes),
)
