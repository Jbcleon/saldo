import { gzipSync } from 'node:zlib'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'

const ROUTES = [
  '/',
  '/movimientos',
  '/movimientos?status=needs_review',
  '/cuentas',
  '/cuentas?agrupar=producto',
  '/tarjetas',
  '/planificacion',
  '/metas',
  '/automatizacion',
  '/configuracion',
  '/registrar',
  '/mas',
]

async function expectSound(page: Page, path: string) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true)
  expect((await new AxeBuilder({ page }).analyze()).violations, path).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  test(`todas las rutas son accesibles y sin desborde en tema ${scheme}`, async ({ page }) => {
    test.slow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.emulateMedia({ colorScheme: scheme })
    await page.context().addCookies([{ name: 'saldo-theme', value: scheme, url: 'http://localhost:3100' }])
    for (const path of ROUTES) {
      await page.goto(path)
      await expectSound(page, path)
    }
    expect(errors).toEqual([])
  })
}

test('las páginas privadas no se guardan en caché', async ({ request }) => {
  for (const path of ['/', '/movimientos', '/cuentas']) {
    expect((await request.get(path)).headers()['cache-control'], path).toContain('no-store')
  }
})

test('estados vacío y de error', async ({ page }) => {
  await page.goto('/?escenario=vacio')
  await expect(page.getByText('Todavía no hay nada que mostrar')).toBeVisible()
  await expectSound(page, 'vacío')
  await page.goto('/?escenario=error')
  await expect(page.getByRole('alert').filter({ hasText: 'No pudimos cargar tus datos' })).toBeVisible()
  await expectSound(page, 'error')
})

test('estado de carga', async ({ page }) => {
  await page.goto('/?escenario=lento', { waitUntil: 'commit' })
  await expect(page.getByRole('status').filter({ hasText: 'Cargando tus datos' })).toBeAttached()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})

test('una cotización de referencia muestra su fecha y procedencia', async ({ page }) => {
  for (const path of ['/', '/cuentas']) {
    await page.goto(path)
    const note = page.getByText(/Cotización de referencia del 11 de diciembre de 2026: 1 USD/)
    await expect(note).toBeHidden()
    // El diálogo abre con teclado y explica fecha y procedencia.
    await page.getByRole('button', { name: 'Cotización de referencia', exact: true }).first().press('Enter')
    await expect(note.first()).toBeVisible()
  }
})

test('navegación adaptable', async ({ page }, info) => {
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Principal' })
  await expect(nav).toBeVisible()
  if (info.project.name === 'iphone') {
    await expect(nav.getByRole('link')).toHaveText(['Inicio', 'Actividad', 'Tarjetas', 'Planificar', 'Más'])
    await nav.getByRole('link', { name: 'Más' }).click()
    await page.getByRole('main').getByRole('link', { name: 'Metas' }).click()
    await expect(nav.getByRole('link', { name: 'Más' })).toHaveAttribute('aria-current', 'page')
  } else {
    await expect(nav.getByRole('link')).toHaveCount(8)
    await nav.getByRole('link', { name: 'Metas' }).click()
    await expect(nav.getByRole('link', { name: 'Metas' })).toHaveAttribute('aria-current', 'page')
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Metas' })).toBeVisible()
})

test('filtrar y paginar movimientos sin salir de la URL', async ({ page }, info) => {
  await page.goto('/movimientos')
  const search = await page.getByRole('searchbox', { name: 'Buscar' }).boundingBox()
  const submit = await page.getByRole('button', { name: 'Buscar', exact: true }).boundingBox()
  const filters = await page.getByRole('button', { name: 'Filtros', exact: true }).boundingBox()
  expect(search).not.toBeNull()
  expect(submit).not.toBeNull()
  expect(filters).not.toBeNull()
  if (search && submit && filters) {
    expect(filters.height).toBeCloseTo(submit.height)
    expect(filters.y).toBeCloseTo(submit.y)
    if (info.project.name === 'iphone') expect(search.y + search.height).toBeLessThan(submit.y)
    else expect(search.y).toBeCloseTo(submit.y)
  }
  await page.getByRole('link', { name: 'Siguiente', exact: true }).click()
  await expect(page).toHaveURL(/pagina=2&cursor=15/)
  await expect(page.getByText('Página 2', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Anterior', exact: true }).click()
  // La navegación es del lado del cliente: hay que esperarla antes de escribir en el formulario nuevo.
  await expect(page).toHaveURL(/\/movimientos$/)
  await expect(page.getByRole('link', { name: 'Anterior', exact: true })).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('arriendo')
  await page.getByRole('button', { name: 'Buscar', exact: true }).click()
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2)
  await page.getByRole('link', { name: 'Quitar filtros' }).click()
  await expect(page.getByRole('searchbox', { name: 'Buscar' })).toHaveValue('')
})

test('el tema elegido persiste y "Automático" lo quita', async ({ page }) => {
  await page.goto('/configuracion')
  await page.getByText('Oscuro', { exact: true }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('radio', { name: 'Oscuro' })).toBeChecked()
  await page.getByText('Automático', { exact: true }).click()
  await page.reload()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme')
})

test('el enlace para saltar al contenido es lo primero al usar teclado', async ({ page }, info) => {
  test.skip(info.project.name !== 'mac', 'navegación con teclado')
  await page.goto('/')
  // WebKit en macOS solo recorre enlaces con Option+Tab.
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Tab')
  await expect(page.getByRole('link', { name: 'Saltar al contenido' })).toBeFocused()
})

test('cada ruta respeta el presupuesto de 200 KB de JavaScript comprimido', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mac', 'basta medir una vez')
  for (const path of ROUTES) {
    const scripts = new Set<string>()
    page.removeAllListeners('response')
    page.on('response', (r) => {
      if (r.url().includes('/_next/') && r.url().endsWith('.js')) scripts.add(r.url())
    })
    await page.goto(path, { waitUntil: 'networkidle' })
    let bytes = 0
    for (const url of scripts) bytes += gzipSync(await (await request.get(url)).body()).length
    info.annotations.push({ type: 'js-gzip', description: `${path}: ${(bytes / 1024).toFixed(1)} KB` })
    expect(bytes, path).toBeLessThanOrEqual(200 * 1024)
  }
})

test('el primer uso es claro incluso con un dispositivo oscuro', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/configuracion')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.getByRole('radio', { name: 'Claro', exact: true })).toBeChecked()
  await page.getByText('Automático', { exact: true }).click()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme')
  expect(await page.locator('html').evaluate((el) => getComputedStyle(el).colorScheme)).toContain('dark')
})
