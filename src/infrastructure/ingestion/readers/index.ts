import type { DocumentReader } from '@/application/ingestion/adapters'
import { csvReader } from './csv'
import { pdfReader, xlsReader, xlsxReader } from './isolated'
import { ofxReader } from './ofx'

/** En orden: el CSV no tiene firma y se prueba al final. */
export const READERS: readonly DocumentReader[] = [xlsReader, xlsxReader, pdfReader, ofxReader, csvReader]
