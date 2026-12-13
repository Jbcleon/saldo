import { type ChildProcess, spawn } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

/**
 * Modo local sin base: nada escucha en el puerto de la URL. Comprueba que un fallo se muestra como tal y que la
 * demostración nunca ocupa su lugar. Usa el mismo build que el resto, con otro servidor.
 */
const PORTS: Record<string, number> = { mac: 3101, ipad: 3102, iphone: 3103 }
const ROUTES = ['/', '/movimientos', '/cuentas', '/tarjetas', '/registrar', '/revision', '/configuracion/categorias']
let server: ChildProcess
let base = ''

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browserName: _ }, info) => {
  const port = PORTS[info.project.name] ?? 3104
  base = `http://localhost:${port}`
  server = spawn('node_modules/.bin/next', ['start', '--port', String(port)], {
    env: { ...process.env, SALDO_DATA_MODE: 'local', SALDO_DATABASE_URL: 'postgresql://saldo_api@127.0.0.1:1/none' },
    stdio: 'ignore',
  })
  await expect
    .poll(
      () =>
        fetch(`${base}/mas`)
          .then((r) => r.ok)
          .catch(() => false),
      { timeout: 30_000 },
    )
    .toBe(true)
})

test.afterAll(() => {
  server?.kill()
})

test('un fallo en modo local nunca muestra la demostración', async ({ page }) => {
  for (const route of ROUTES) {
    // `escenario` solo existe en la demostración: en modo local se ignora.
    await page.goto(`${base}${route}?escenario=normal`)
    await expect(page.getByRole('alert').filter({ hasText: 'No pudimos cargar tus datos' })).toBeVisible()
    await expect(page.getByText('Modo local con datos sintéticos')).toBeVisible()
    await expect(page.getByText(/Demostración|Cuenta corriente|Feria del barrio/)).toHaveCount(0)
  }
})

test('el formulario de cuenta valida en el servidor y es accesible', async ({ page }) => {
  await page.goto(`${base}/cuentas/nueva`)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.getByLabel('Nombre').fill('Cuenta de prueba')
  await page.getByLabel('Cuánto').fill('10,5')
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await expect(page.getByText(/Escribe el saldo/)).toBeVisible()
  // Lo escrito se conserva tras un error.
  await expect(page.getByLabel('Nombre')).toHaveValue('Cuenta de prueba')
  await page.getByLabel('Cuánto').fill('10.500')
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await expect(page.getByText(/No sabemos si se guardó/)).toBeVisible()
})
