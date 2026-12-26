import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

test('los desgloses abren un diálogo sin mover la página y devuelven el foco', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Inicio' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Últimos movimientos' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Ingresos y gastos por mes' })).toBeVisible()
  const showMonths = page.getByText('Ver montos por mes', { exact: true })
  const hideMonths = page.getByText('Ocultar montos por mes', { exact: true })
  await showMonths.click()
  await expect(hideMonths).toBeVisible()
  await expect(showMonths).toBeHidden()
  await hideMonths.click()
  await expect(showMonths).toBeVisible()

  const trigger = page.locator('button.figure-summary').filter({ hasText: 'Tu dinero líquido' })
  await trigger.scrollIntoViewIfNeeded()
  await trigger.focus()
  const before = await trigger.boundingBox()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Tu dinero líquido', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  expect(await trigger.boundingBox()).toEqual(before)
  const close = dialog.getByRole('button', { name: 'Cerrar detalle' })
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await dialog.getByRole('button', { name: 'Cerrar detalle' }).click()
  await expect(trigger).toBeFocused()
})

test('el diálogo cabe en claro y oscuro y cierra al tocar fuera', async ({ page }) => {
  await page.goto('/desglose?meses=3&escenario=normal')
  await expect(page).toHaveURL('/?meses=3&escenario=normal#desglose')
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value
    }, theme)
    const trigger = page.getByRole('button', { name: /^Tu dinero líquido/ })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Tu dinero líquido', exact: true })
    await expect(dialog.getByRole('heading', { name: 'Tu dinero líquido', exact: true })).toBeVisible()
    const box = await dialog.boundingBox()
    const viewport = page.viewportSize()
    expect(
      box &&
        viewport &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= viewport.width &&
        box.y + box.height <= viewport.height,
    ).toBe(true)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
    await page.mouse.click(2, 2)
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  }
})
