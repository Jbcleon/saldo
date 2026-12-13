import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'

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
  await page.getByLabel('Cuánto').fill(balance)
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
  await createAccount(page, 'Recorrido tarjeta', 'Tarjeta de crédito', '0')

  await register(page, 'gasto', { Cuenta: 'Recorrido corriente', Importe: '10.000', Descripción: 'Compra recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await register(page, 'transferencia', {
    Desde: 'Recorrido corriente',
    Hacia: 'Recorrido ahorro',
    'Importe que sale': '20.000',
    Descripción: 'Ahorro recorrido',
  })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await register(page, 'gasto', { Cuenta: 'Recorrido tarjeta', Importe: '30.000', Descripción: 'Tarjeta recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await expectBalance(page, 'Recorrido tarjeta', '$30.000')
  await register(page, 'pago', {
    Desde: 'Recorrido corriente',
    'Deuda que pagas': 'Recorrido tarjeta',
    'Importe que sale': '30.000',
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

  await register(page, 'gasto', { Cuenta: 'Recorrido corriente', Importe: '5.000', Descripción: 'Error recorrido' })
  await expect(page.getByText('Movimiento registrado.')).toBeVisible()
  await openMovement(page, 'Error recorrido')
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

test('las pantallas con datos guardados son accesibles y sin desborde', async ({ page }) => {
  for (const route of ['/', '/movimientos', '/cuentas', '/registrar', '/tarjetas', '/configuracion/categorias']) {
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
