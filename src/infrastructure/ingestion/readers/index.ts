import type { DocumentReader } from '@/application/ingestion/adapters'
import { csvReader } from './csv'
import { ofxReader } from './ofx'
import { pdfReader } from './pdf'
import { xlsReader, xlsxReader } from './workbook'

/** En orden: el CSV no tiene firma y se prueba al final. */
export const READERS: readonly DocumentReader[] = [xlsReader, xlsxReader, pdfReader, ofxReader, csvReader]
