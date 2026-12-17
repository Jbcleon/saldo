// Solo genera ejemplos sintéticos. No conecta al backend, correo ni bancos.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import '../db/typescript.mjs'

const { civilDate } = await import('../../src/application/dates.ts')
const { addDays } = await import('../../src/domain/credit/calendar.ts')
const { mailsAt } = await import('./samples.ts')
const { accountRows, csv } = await import('./documents.ts')
const today = civilDate(new Date())
const statement = {
  issuedOn: today,
  account: '0012340099',
  opening: 100000,
  movements: [
    { on: addDays(today, -4), description: 'PAGO: LIBRERIA FICTICIA', amount: -18990 },
    { on: addDays(today, -1), description: 'ABONO PERSONA EJEMPLO', amount: 20000 },
  ],
}
async function generated(path, content) {
  const file = resolve(path)
  const bytes = Buffer.from(content)
  await mkdir(dirname(file), { recursive: true })
  try {
    await writeFile(file, bytes, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (!(await readFile(file)).equals(bytes))
      throw new Error('Ya existen documentos diferentes; usa un directorio de build nuevo')
  }
}
await generated('data/importacion/correos.json', JSON.stringify(mailsAt(today)))
await generated('public/muestras/cartola.csv', csv(accountRows(statement)))
console.log('Ejemplos sintéticos de cartola y buzón preparados sin conexiones externas.')
