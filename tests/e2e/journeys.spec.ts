import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'
import { accountRows, workbook } from '../../scripts/ingestion/documents'

/**
 * Recorridos del modo local contra PostgreSQL 17, desde la interfaz. Usa su propia base (contenedor aparte) y la recrea
 * en cada ejecución. Sin Docker se omite en el equipo, pero en CI falla.
 */
const PORT = 3110
const DATABASE_URL = 'postgresql://saldo_api@127.0.0.1:55451/saldo_local'
const base = `http://localhost:${PORT}`
const docker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0
let server: ChildProcess | undefined

test.describe.configure({ mode: 'serial' })
test.beforeEach(({ browserName: _ }, info) => {
  test.skip(info.project.name !== 'mac', 'los recorridos se prueban una vez')
  test.skip(!docker && !process.env.CI, 'necesita Docker')
})

test.beforeAll(async ({ browserName: _ }, info) => {
  if (info.project.name !== 'mac' || (!docker && !process.env.CI)) return
  test.setTimeout(240_000)
  const env = { ...process.env, SALDO_DATA_MODE: 'local', SALDO_DATABASE_URL: DATABASE_URL }
  execFileSync(process.execPath, ['scripts/db/local.mjs', '--reset'], { env, stdio: 'inherit' })
  server = spawn('node_modules/.bin/next', ['start', '--port', String(PORT)], { env, stdio: 'ignore' })
  await expect
    .poll(
      () =>
        fetch(`${base}/mas`)
          .then((response) => response.ok)
          .catch(() => false),
      { timeout: 30_000 },
    )
    .toBe(true)
})

test.afterAll(() => {
  server?.kill()
})

async function createAccount(page: Page, name: string, kind: string, balance: string) {
  await page.goto(`${base}/cuentas/nueva`)
  await page.getByLabel('Nombre').fill(name)
  await page.getByLabel('Tipo').selectOption({ label: kind })
  await page
    .getByLabel(kind === 'Tarjeta de crédito' ? 'Cupo usado' : 'Saldo inicial en la cuenta', { exact: true })
    .fill(balance)
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await expect(page.getByText('Cuenta creada.')).toBeVisible()
}

/** El saldo se lee de la fila de la cuenta, tras recargar: es lo que quedó guardado. */
async function expectBalance(page: Page, name: string, balance: string) {
  await page.goto(`${base}/cuentas`)
  await expect(page.locator('.account-row', { hasText: name }).locator('.amount').first()).toHaveText(balance)
}

const optionFor = (name: string) => ({ label: `${name} (CLP)` })

async function register(page: Page, kind: 'gasto' | 'transferencia' | 'pago', fields: Record<string, string>) {
  await page.goto(`${base}/registrar?tipo=${kind}`)
  for (const [label, value] of Object.entries(fields)) {
    const field = page.getByLabel(label, { exact: true })
    if (['Cuenta', 'Desde', 'Hacia', 'Deuda que pagas'].includes(label)) await field.selectOption(optionFor(value))
    else await field.fill(value)
  }
  await page.getByRole('button', { name: /^Registrar (gasto|transferencia|pago de deuda)$/ }).click()
}

async function openMovement(page: Page, description: string) {
  await page.goto(`${base}/movimientos?search=${encodeURIComponent(description)}`)
  await page.getByRole('link', { name: description, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: description })).toBeVisible()
}

async function refund(page: Page, description: string, portion: string) {
  await page.getByRole('button', { name: 'Registrar devolución', exact: true }).click()
  await page.getByLabel('Cuenta que la recibe').selectOption(optionFor('Recorrido corriente'))
  await page.getByLabel('Importe recibido').fill('4.000')
  await page.getByLabel('Descripción').fill(description)
  if (portion) {
    await page.getByLabel(/Parte de la compra devuelta/).fill(portion)
    await page.getByLabel('Respaldo de esa parte').fill('Nota de crédito sintética')
  }
  await page.getByRole('button', { name: 'Registrar devolución' }).click()
}

test('crear cuentas, gastar, transferir y pagar la tarjeta deja los saldos correctos', async ({ page }) => {
  await createAccount(page, 'Recorrido corriente', 'Cuenta corriente', '100.000')
  await createAccount(page, 'Recorrido ahorro', 'Ahorro', '0')

  await page.goto(`${base}/tarjetas`)
  await page.getByRole('link', { name: 'Agregar tarjeta' }).click()
  await expect(page.getByRole('heading', { name: 'Agregar tarjeta' })).toBeVisible()
  await expect(page.getByLabel('Tipo', { exact: true })).toHaveValue('credit_card')
  await page.getByRole('link', { name: 'Volver a Tarjetas' }).click()
  await expect(page).toHaveURL(`${base}/tarjetas`)

  await page.getByRole('link', { name: 'Agregar tarjeta' }).click()
  await page.getByLabel('Nombre', { exact: true }).fill('Recorrido tarjeta')
  await page.getByLabel('Cupo usado', { exact: true }).fill('0')
  await page.getByRole('button', { name: 'Crear tarjeta' }).click()
  await page.getByRole('link', { name: 'Configurar cupo total' }).click()
  await expect(page.getByRole('dialog', { name: 'Cupo y fechas' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'Volver a Tarjetas' }).click()
  await expect(page.getByRole('heading', { name: 'Recorrido tarjeta' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Agregar tarjeta' })).toBeVisible()

  await register(page, 'gasto', { Cuenta: 'Recorrido corriente', Monto: '10.000', Descripción: 'Compra recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await register(page, 'transferencia', {
    Desde: 'Recorrido corriente',
    Hacia: 'Recorrido ahorro',
    'Monto que sale': '20.000',
    Descripción: 'Ahorro recorrido',
  })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await register(page, 'gasto', { Cuenta: 'Recorrido tarjeta', Monto: '30.000', Descripción: 'Tarjeta recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await expectBalance(page, 'Recorrido tarjeta', '$30.000')
  await register(page, 'pago', {
    Desde: 'Recorrido corriente',
    'Deuda que pagas': 'Recorrido tarjeta',
    'Monto que sale': '30.000',
    Descripción: 'Pago recorrido',
  })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()

  await expectBalance(page, 'Recorrido corriente', '$40.000')
  await expectBalance(page, 'Recorrido ahorro', '$20.000')
  await expectBalance(page, 'Recorrido tarjeta', '$0')
})

test('devolver y revertir corrigen sin borrar', async ({ page }) => {
  await openMovement(page, 'Compra recorrido')
  await refund(page, 'Devolución recorrido', '4.000')
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await expectBalance(page, 'Recorrido corriente', '$44.000')

  await register(page, 'gasto', { Cuenta: 'Recorrido corriente', Monto: '5.000', Descripción: 'Error recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await openMovement(page, 'Error recorrido')
  const detail = page.locator('section', { has: page.getByRole('heading', { name: 'Detalle', exact: true }) })
  await expect(detail.getByRole('button', { name: 'Ver origen' })).toBeVisible()
  await detail.getByRole('button', { name: 'Revertir', exact: true }).click()
  await page.getByLabel('Motivo').fill('Se registró dos veces')
  await page.getByLabel('Confirmo que quiero revertirlo').check()
  await page.getByRole('button', { name: 'Revertir movimiento' }).click()
  await expect(page.getByRole('link', { name: 'Revertido: ver la reversión' })).toBeVisible()
  await expectBalance(page, 'Recorrido corriente', '$44.000')
})

test('lo que no tiene evidencia queda en revisión y se puede descartar', async ({ page }) => {
  await openMovement(page, 'Tarjeta recorrido')
  await refund(page, 'Devolución sin respaldo', '')
  await expect(page.getByText(/Quedó en la cola de revisión/)).toBeVisible()
  await expectBalance(page, 'Recorrido corriente', '$44.000')

  await page.goto(`${base}/revision`)
  const item = page.getByRole('listitem').filter({ hasText: 'Devolución sin respaldo' })
  await expect(item.getByText('Falta saber qué parte de la compra se devolvió.')).toBeVisible()
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
  await item.getByText('Descartar', { exact: true }).click()
  await item.getByRole('button', { name: 'Descartar definitivamente' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Devolución sin respaldo' })).toHaveCount(0)
})

test('tarjeta: cupo, compra en cuotas, estado de cuenta y pago', async ({ page }) => {
  await createAccount(page, 'Recorrido crédito', 'Tarjeta de crédito', '0')
  await page.goto(`${base}/tarjetas`)
  await page
    .locator('article', { has: page.getByRole('heading', { name: 'Recorrido crédito' }) })
    .getByRole('link', { name: 'Administrar', exact: true })
    .click()
  await expect(page.getByRole('heading', { level: 1, name: 'Recorrido crédito' })).toBeVisible()
  const card = page.url()
  const cardActions = page.getByRole('navigation', { name: 'Acciones de la tarjeta' })
  const pay = await cardActions.getByRole('link', { name: 'Registrar pago' }).boundingBox()
  const account = await cardActions.getByRole('link', { name: 'Ver la cuenta' }).boundingBox()
  const header = await page.locator('.page-heading').boundingBox()
  expect(pay && account && header).toBeTruthy()
  if (pay && account && header) {
    expect(Math.abs(pay.y - account.y)).toBeLessThanOrEqual(1)
    expect(account.x - pay.x - pay.width).toBeLessThanOrEqual(12)
    expect(Math.abs(account.x + account.width - header.x - header.width)).toBeLessThanOrEqual(1)
  }
  await page
    .getByRole('article', { name: 'Resumen de la tarjeta' })
    .getByRole('button', { name: 'Cupo y fechas', exact: true })
    .click()
  await page.getByLabel('Cupo total').fill('500.000')
  await page.getByLabel('Día de cierre').fill('20')
  await page.getByLabel('Día de vencimiento').fill('5')
  await page.getByRole('button', { name: 'Guardar condiciones' }).click()
  await expect(page.getByText('Condiciones guardadas.')).toBeVisible()

  await page.goto(`${base}/registrar`)
  await page.getByLabel('Cuenta', { exact: true }).selectOption(optionFor('Recorrido crédito'))
  await page.getByLabel('Monto', { exact: true }).fill('100.000')
  await page.getByLabel('Cuotas sin interés').fill('3')
  await page.getByLabel('Descripción').fill('Cuotas recorrido')
  await page.getByRole('button', { name: 'Registrar gasto' }).click()
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()

  const figure = (label: string) => page.locator('.card-figures > div', { hasText: label }).first().locator('.amount')
  await page.goto(card)
  await expect(figure('Deuda')).toHaveText('$100.000')
  await expect(figure('Cupo disponible')).toHaveText('$400.000')
  // El primer resto va a la primera cuota.
  await expect(page.getByRole('link', { name: 'Cuotas recorrido, cuota 1 de 3' })).toBeVisible()
  await expect(page.getByText('$33.334').first()).toBeVisible()

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())
  const later = new Date(Date.parse(`${today}T00:00:00Z`) + 15 * 86_400_000).toISOString().slice(0, 10)
  // Solo cuentan los pagos posteriores al cierre, así que el cierre informado es de ayer.
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const statement = page.locator('section', { has: page.getByRole('heading', { name: 'Último estado de cuenta' }) })
  await statement.getByRole('button', { name: 'Registrar estado de cuenta', exact: true }).click()
  await page.getByLabel('Fecha de cierre').fill(yesterday)
  await page.getByLabel('Fecha de vencimiento').fill(later)
  await page.getByLabel('Total facturado').fill('33.334')
  await page.getByRole('button', { name: 'Guardar estado de cuenta' }).click()
  await expect(page.getByText(/Estado de cuenta guardado/)).toBeVisible()
  await page.goto(card)
  await expect(page.getByText(/Pendiente de pago\./)).toBeVisible()

  await register(page, 'pago', {
    Desde: 'Recorrido corriente',
    'Deuda que pagas': 'Recorrido crédito',
    'Monto que sale': '33.334',
    Descripción: 'Pago de cuota',
  })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await page.goto(card)
  await expect(page.getByText(/^Pagado\. Vence/)).toBeVisible()
  await expect(figure('Deuda')).toHaveText('$66.666')
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('lo que viene reúne las cuotas por fecha de vencimiento', async ({ page }) => {
  await page.goto(`${base}/planificacion?meses=6`)
  await expect(page.getByLabel('Horizonte', { exact: true })).toHaveValue('6')
  const due = page.locator('section', { has: page.getByRole('heading', { name: /^Calendario hasta el/ }) })
  await expect(due.getByRole('link', { name: 'Pago de Recorrido crédito' }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Pagos por mes' })).toBeVisible()
  await page.goto(`${base}?vista=detalle`)
  await expect(page.getByRole('link', { name: 'Ver la planificación' })).toBeVisible()
})

test('la evolución mensual sale de lo registrado', async ({ page }) => {
  await page.goto(`${base}/planificacion`)
  await expect(page.getByRole('heading', { name: /^Gastos por categoría/ })).toBeVisible()

  const trend = page.locator('section', { has: page.getByRole('heading', { name: 'Evolución de los últimos meses' }) })
  // Los datos sintéticos abren sus cuentas a principios de año, así que hay seis meses completos.
  await expect(trend.getByRole('listitem')).toHaveCount(6)
  // Gastos del mes en curso: 10.000 + 30.000 + 100.000 + 5.000 revertidos, menos la reversión y 4.000 devueltos.
  await expect(trend.getByRole('listitem').last().getByText('$136.000', { exact: true })).toBeVisible()
  await expect(trend.getByText('Evolución no disponible')).toHaveCount(0)
})

test('saldo inicial posterior y cierre piden confirmación', async ({ page }) => {
  await page.goto(`${base}/cuentas/nueva`)
  await page.getByLabel('Nombre').fill('Recorrido sin saldo')
  await page.getByLabel('Saldo inicial', { exact: true }).selectOption('unknown')
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await page.getByRole('link', { name: 'Ver la cuenta' }).click()
  await page.getByLabel(/^Saldo al/).fill('0')
  await page.getByRole('button', { name: 'Guardar saldo inicial' }).click()
  await expect(page.getByText(/no se puede deshacer: marca la confirmación/)).toBeVisible()
  await page.getByLabel(/Si el saldo era cero/).check()
  await page.getByRole('button', { name: 'Guardar saldo inicial' }).click()
  await expect(page.getByRole('button', { name: 'Guardar saldo inicial' })).toHaveCount(0)
  const balance = page.locator('section', { has: page.getByRole('heading', { name: 'Saldo', exact: true }) })
  await expect(balance.getByRole('link', { name: 'Ver movimientos' })).toBeVisible()
  await expect(balance.getByRole('button', { name: 'Ajustar saldo' })).toBeVisible()
  const management = page.locator('section', { has: page.getByRole('heading', { name: 'Administrar cuenta' }) })
  await management.getByRole('button', { name: 'Cerrar cuenta' }).click()
  const closing = page.getByRole('dialog', { name: 'Cerrar cuenta' })
  await closing.getByLabel(/Confirmo que quiero cerrarla/).check()
  await closing.getByRole('button', { name: 'Cerrar cuenta' }).click()
  await expect(page.getByText(/cerrada el/)).toBeVisible()
  await page.goto(`${base}/cuentas`)
  const closedAccount = page.getByRole('link', { name: /Recorrido sin saldo/ })
  await expect(closedAccount).toBeHidden()
  await page.getByText(/^Cuentas cerradas \(/).click()
  await expect(closedAccount).toBeVisible()
  await page.goto(`${base}/cuentas/nueva`)
  await page.getByLabel('Nombre').fill('Recorrido cuenta duplicada')
  await page.getByLabel('Saldo inicial en la cuenta', { exact: true }).fill('0')
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await page.getByRole('link', { name: 'Ver la cuenta' }).click()
  await page.getByRole('button', { name: 'Eliminar cuenta', exact: true }).click()
  const deletion = page.getByRole('dialog', { name: 'Eliminar cuenta' })
  await deletion.getByLabel('Confirmo que quiero eliminar esta cuenta.').check()
  await deletion.getByRole('button', { name: 'Eliminar definitivamente' }).click()
  await expect(page).toHaveURL(`${base}/cuentas`)
  await expect(page.getByRole('link', { name: /Recorrido cuenta duplicada/ })).toHaveCount(0)
})

async function closeConsultation(page: Page) {
  // Una escritura puede desmontar el diálogo mientras termina la respuesta.
  // Escape también funciona si ya se cerró; comprobamos siempre el resultado.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** Sigue la acción visible y devuelve el formulario activo, conservando las mismas comprobaciones financieras. */
async function disclose(page: Page, title: string) {
  await closeConsultation(page)
  if (title === 'Apartar o liberar' || title === 'Completar') {
    await page.getByRole('button', { name: 'Administrar meta', exact: true }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: title, exact: true }).click()
    return dialog
  }
  const trigger =
    title === 'Nueva meta' ? 'Crear meta' : title === 'Agregar gasto o ingreso' ? 'Agregar compromiso' : title
  await page
    .getByRole('button', { name: new RegExp(`^${trigger}`) })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  if (title === 'Pagar o vincular') await dialog.getByRole('button', { name: 'Registrar pago', exact: true }).click()
  return dialog
}

test('planificar: recurrencia, omisión, meta con reserva y calendario de un crédito', async ({ page }) => {
  // Recorre cuatro pantallas y varias escrituras: con la suite completa no cabe en el límite normal.
  test.slow()
  await page.goto(`${base}/planificacion`)
  const recurrence = await disclose(page, 'Agregar gasto o ingreso')
  await recurrence.getByLabel('Descripción').fill('Arriendo recorrido')
  await recurrence.getByLabel('Importe', { exact: true }).fill('7.000')
  await recurrence.getByLabel('Cuenta', { exact: true }).selectOption({ label: 'Recorrido corriente' })
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())
  await recurrence.getByLabel('Primera fecha').fill(today)
  await recurrence.getByRole('button', { name: 'Crear' }).click()
  await closeConsultation(page)
  const due = page.locator('li', { hasText: 'Arriendo recorrido' }).first()
  await expect(due).toContainText('Esperado')
  await due.getByRole('button', { name: 'Gestionar', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Omitir una ocurrencia', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Omitir esta vez' }).click()
  const resolved = await disclose(page, 'Pagadas y omitidas')
  await expect(resolved.locator('li', { hasText: 'Arriendo recorrido' })).toContainText('Omitido')
  await expectBalance(page, 'Recorrido corriente', '$10.666')

  await page.goto(`${base}/metas`)
  const goal = await disclose(page, 'Nueva meta')
  await goal.getByLabel('Nombre').fill('Meta recorrido')
  await goal.getByLabel('Objetivo (opcional)').fill('40.000')
  await goal.getByRole('button', { name: 'Crear meta' }).click()
  await closeConsultation(page)
  await expect(page.getByRole('heading', { name: 'Meta recorrido' })).toBeVisible()
  const goalActions = page
    .locator('li', { has: page.getByRole('heading', { name: 'Meta recorrido', exact: true }) })
    .first()
    .locator('.goal-actions')
  const detailBox = await goalActions.getByRole('button', { name: 'Ver detalle', exact: true }).boundingBox()
  const manageBox = await goalActions.getByRole('button', { name: 'Administrar meta', exact: true }).boundingBox()
  expect(detailBox && manageBox && manageBox.x - detailBox.x - detailBox.width >= 16).toBe(true)
  expect(detailBox && manageBox && detailBox.height >= 44 && manageBox.height >= 44).toBe(true)

  const reserve = await disclose(page, 'Apartar o liberar')
  await reserve.getByLabel('Cuenta', { exact: true }).selectOption({ label: 'Recorrido corriente (CLP)' })
  await reserve.getByLabel('Total apartado en esa cuenta').fill('8.000')
  await reserve.getByRole('button', { name: 'Guardar reserva' }).click()
  await expect(reserve.getByText(/Reserva guardada/)).toBeVisible()
  await page.reload()
  await expect(page.locator('li', { hasText: 'Meta recorrido' }).first()).toContainText('$8.000')
  // Completar libera lo apartado y se puede reactivar, sin recuperar la reserva.
  const complete = await disclose(page, 'Completar')
  await complete.getByLabel('Confirmo que la di por cumplida').check()
  await complete.getByRole('button', { name: 'Completar' }).click()
  await closeConsultation(page)
  await expect(page.getByRole('button', { name: 'Completadas y canceladas (1)', exact: true })).toBeVisible()
  const closed = await disclose(page, 'Completadas y canceladas')
  await closed.getByRole('button', { name: 'Reactivar' }).click()
  await closeConsultation(page)
  await expect(page.getByRole('heading', { name: 'Meta recorrido' })).toBeVisible()
  await expect(page.locator('li', { hasText: 'Meta recorrido' }).first()).not.toContainText('$8.000')
  await expectBalance(page, 'Recorrido corriente', '$10.666')

  await createAccount(page, 'Recorrido préstamo', 'Crédito de consumo', '200.000')
  await page.goto(`${base}/tarjetas`)
  await page.getByRole('link', { name: 'Cuotas de Recorrido préstamo' }).click()
  const schedule = await disclose(page, 'Cargar el calendario')
  await schedule.getByLabel('Fecha del documento').fill(today)
  await schedule.getByRole('textbox', { name: /^Cuotas/ }).fill(`1;${today};6.000;5.000;1.000;0;0`)
  await schedule.getByRole('button', { name: 'Guardar calendario' }).click()
  await closeConsultation(page)
  await expect(page.getByText('Cuota 1')).toBeVisible()
  const pay = await disclose(page, 'Pagar o vincular')
  await pay.getByLabel('Desde', { exact: true }).selectOption({ label: 'Recorrido corriente (CLP)' })
  await pay.getByRole('button', { name: 'Registrar pago' }).click()
  await closeConsultation(page)
  await expect(page.getByRole('button', { name: 'Pagadas (1)', exact: true })).toBeVisible()
  await expectBalance(page, 'Recorrido corriente', '$4.666')
  await expectBalance(page, 'Recorrido préstamo', '$195.000')
})

test('importar una cartola: revisar, confirmar y conciliar con lo anotado a mano', async ({ page }) => {
  test.slow()
  await createAccount(page, 'Corriente para corregir', 'Cuenta corriente', '0')
  await register(page, 'gasto', { Cuenta: 'Recorrido corriente', Monto: '1.234', Descripción: 'Anotado recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())
  const movements = [
    { on: today, description: 'Anotado recorrido', amount: -1_234 },
    { on: today, description: 'Importado recorrido', amount: -2_000 },
    { on: today, description: 'Devolución importada', amount: 500 },
  ]
  const statement = { issuedOn: today, account: '0012340099', opening: 500_000, movements }
  const cartola = Buffer.from(workbook({ cartola: accountRows(statement) }, 'xls'))

  await page.goto(`${base}/automatizacion`)
  await page.getByRole('button', { name: 'Importar documento', exact: true }).click()
  await page
    .locator('#file')
    .setInputFiles({ name: 'cartola.xls', mimeType: 'application/vnd.ms-excel', buffer: cartola })
  await page.getByRole('button', { name: 'Ver contenido' }).click()
  await page.getByLabel(/Cuenta 0099 en CLP/).selectOption({ label: 'Recorrido corriente' })
  await page.getByRole('button', { name: 'Importar para revisar' }).click()
  await expect(page.getByText(/3 por confirmar\./)).toBeVisible()

  await closeConsultation(page)
  await page.getByText('Más opciones de importación', { exact: true }).click()
  const links = await disclose(page, 'Cuentas vinculadas')
  await links.getByLabel('Nueva cuenta', { exact: true }).selectOption({ label: 'Corriente para corregir' })
  await links.getByRole('button', { name: 'Guardar vínculo' }).click()
  await expect(links.getByText('Cuenta actual: Corriente para corregir')).toBeVisible()
  await closeConsultation(page)

  await page.getByRole('link', { name: /Importado recorrido/ }).click()
  const changeAccount = page.getByRole('button', { name: 'Cambiar cuenta de este registro' })
  const accountDialog = page.getByRole('dialog', { name: 'Cambiar cuenta de este registro' })
  for (const account of ['Corriente para corregir', 'Recorrido corriente']) {
    await changeAccount.click()
    await accountDialog.getByLabel('¿De qué cuenta es?').selectOption({ label: account })
    await accountDialog.getByRole('button', { name: 'Guardar cuenta' }).click()
    await expect(accountDialog.getByText('Cuenta asignada.', { exact: true })).toBeVisible()
    await closeConsultation(page)
    await page.reload()
    await expect(page.getByText(account, { exact: true }).first()).toBeVisible()
  }
  const reviewActions = page.locator('.form-actions', { has: page.getByRole('button', { name: 'Confirmar gasto' }) })
  const confirm = await reviewActions.getByRole('button', { name: 'Confirmar gasto' }).boundingBox()
  const discard = await reviewActions.getByRole('button', { name: 'Descartar', exact: true }).boundingBox()
  expect(confirm && discard && Math.abs(confirm.y - discard.y) <= 1).toBeTruthy()
  await reviewActions.getByRole('button', { name: 'Descartar', exact: true }).click()
  await page.getByRole('dialog', { name: 'Descartar aviso' }).getByRole('button', { name: 'Descartar aviso' }).click()
  await expect(page.getByRole('button', { name: 'Volver a revisar' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Ver el movimiento' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Volver a revisar' }).click()
  await page.getByRole('button', { name: 'Confirmar gasto' }).click()
  await expect(page.getByRole('link', { name: 'Ver el movimiento' })).toBeVisible()
  await openMovement(page, 'Importado recorrido')
  await page.getByRole('button', { name: 'Ver origen', exact: true }).click()
  await expect(page.getByText('Se importó desde aquí.')).toBeVisible()

  await page.goto(`${base}/automatizacion`)
  await page.getByRole('link', { name: /Anotado recorrido/ }).click()
  await page.getByRole('button', { name: 'Vincular con este movimiento' }).click()
  await expect(page.getByRole('button', { name: 'Volver a revisar' })).toBeVisible()
  await openMovement(page, 'Anotado recorrido')
  await page.getByRole('button', { name: 'Ver origen', exact: true }).click()
  await expect(page.getByText('Se vinculó como respaldo.')).toBeVisible()

  await page.goto(`${base}/automatizacion`)
  await page.getByRole('link', { name: /Devolución importada/ }).click()
  await page.getByRole('link', { name: 'Devolución', exact: true }).click()
  const purchase = page.getByLabel('Compra devuelta', { exact: true })
  const purchaseId = await purchase.getByRole('option').filter({ hasText: 'Importado recorrido' }).getAttribute('value')
  if (!purchaseId) throw new Error('sin compra para devolver')
  await purchase.selectOption(purchaseId)
  await page.getByLabel('Parte de la compra devuelta').fill('500')
  await page.getByLabel('Respaldo de esa parte').fill('Nota de crédito sintética')
  await page.getByRole('button', { name: 'Confirmar devolución' }).click()
  await expect(page.getByRole('link', { name: 'Ver el movimiento' })).toBeVisible()
  await openMovement(page, 'Devolución importada')
  await page.getByRole('button', { name: 'Ver origen', exact: true }).click()
  await expect(page.getByText('Se importó desde aquí.')).toBeVisible()
  await expectBalance(page, 'Recorrido corriente', '$1.932')
  await page.goto(`${base}/automatizacion`)
  await expect(page.getByText('Nada por revisar')).toBeVisible()
})

test('los documentos recibidos se consultan en un diálogo con desplazamiento propio', async ({ page }) => {
  await page.goto(`${base}/automatizacion`)
  await page.getByText('Más opciones de importación', { exact: true }).click()
  const trigger = page.getByRole('button', { name: /^Documentos recibidos/ })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: /^Documentos recibidos/ })
  await expect(dialog.getByText('cartola.xls', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/2 importados, 1 conciliados/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cerrar detalle' }).click()
  await expect(trigger).toBeFocused()
})

test('las pantallas con datos guardados son accesibles y sin desborde', async ({ page }) => {
  // Analiza cada pantalla en tres anchos: con la suite completa no cabe en el límite normal.
  test.slow()
  for (const route of [
    '/',
    '/movimientos',
    '/cuentas',
    '/registrar',
    '/tarjetas',
    '/planificacion',
    '/metas',
    '/automatizacion',
    '/configuracion/categorias',
  ]) {
    await page.goto(`${base}${route}`)
    await expect(page.getByRole('alert').filter({ hasText: 'No pudimos cargar' })).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect((await new AxeBuilder({ page }).analyze()).violations, route).toEqual([])
    for (const width of [390, 834]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route).toBe(true)
    }
    await page.setViewportSize({ width: 1280, height: 720 })
  }
})
