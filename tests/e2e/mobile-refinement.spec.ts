import { expect, test } from '@playwright/test'

test('Configuración no ofrece una acción financiera global y el Inicio no muestra el bloque de horizontes', async ({
  page,
}) => {
  await page.goto('/configuracion')
  await expect(page.locator('.sidebar a[href="/registrar"], .mobile-header a[href="/registrar"]')).toHaveCount(0)
  await expect(page.getByRole('main').getByRole('link', { name: 'Registrar', exact: true })).toHaveCount(0)
  await page.goto('/')
  await expect(page.locator('.page-heading').getByRole('navigation', { name: 'Horizonte' })).toHaveCount(0)
  await expect(page.getByText(/^Tu situación al/)).toHaveCount(0)
})

test('abonos y cargos conservan filtros, y las fechas caben en el panel con viewport reducido', async ({ page }) => {
  await page.goto('/movimientos')
  await page.getByRole('link', { name: 'Abonos', exact: true }).click()
  await expect(page).toHaveURL(/flujo=abonos/)
  await expect(page.locator('.movement-row').first()).toBeVisible()
  expect(
    (await page.locator('.movement-row .movement-amount').allTextContents()).every((value) => value.startsWith('+')),
  ).toBe(true)
  await page.getByRole('button', { name: /^Filtros/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Filtrar movimientos' })
  const submit = dialog.getByRole('button', { name: 'Aplicar filtros' })
  const [button, account, status, from] = await Promise.all([
    submit.boundingBox(),
    dialog.getByLabel('Cuenta', { exact: true }).boundingBox(),
    dialog.getByLabel('Estado', { exact: true }).boundingBox(),
    dialog.getByLabel('Desde', { exact: true }).boundingBox(),
  ])
  expect(button && account && status && from).toBeTruthy()
  if (button && account && status && from) {
    expect(button.height).toBeLessThanOrEqual(48)
    expect(from.y).toBeGreaterThan(Math.max(account.y, status.y))
  }
  const viewport = page.viewportSize()
  if (!viewport) throw new Error('sin viewport')
  await page.setViewportSize({ width: viewport.width, height: 420 })
  await expect(dialog.getByRole('button', { name: 'Cerrar detalle' })).toBeInViewport()
  for (const [label, value] of [
    ['Desde', '2026-11-01'],
    ['Hasta', '2026-12-17'],
  ] as const) {
    const field = dialog.getByLabel(label, { exact: true })
    await field.fill(value)
    const box = await field.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= viewport.width).toBe(true)
  }
  await dialog.getByRole('button', { name: 'Aplicar filtros' }).click()
  await expect(page).toHaveURL(/from=2026-11-01/)
  await expect(page).toHaveURL(/flujo=abonos/)
  await page.getByRole('link', { name: /^Quitar filtro Desde/ }).click()
  await expect(page).not.toHaveURL(/from=/)
  await expect(page).toHaveURL(/to=2026-12-17/)
  await page.getByRole('link', { name: 'Cargos', exact: true }).click()
  await expect(page).toHaveURL(/flujo=cargos/)
  expect(
    (await page.locator('.movement-row .movement-amount').allTextContents()).every((value) => value.startsWith('−')),
  ).toBe(true)
  await page.setViewportSize(viewport)
})
