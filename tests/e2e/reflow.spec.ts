import { expect, type Page, test } from '@playwright/test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { demoReader } from '../../src/app/_data/demo-reader'
import { Available } from '../../src/components/overview/available'
import { formatMoney } from '../../src/components/ui/format'
import { AggregateMoneySchema, MoneySchema, OverviewSchema } from '../../src/contracts'

const ROUTES = ['/', '/movimientos', '/cuentas', '/tarjetas', '/configuracion', '/mas']

/** Mismo ensayo de texto aislado de la auditoría; no equivale a Dynamic Type físico. */
async function enlargeText(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    const nodes = [...document.querySelectorAll<HTMLElement>('body, body *')]
    const sizes = nodes.map((node) => Number.parseFloat(getComputedStyle(node).fontSize))
    nodes.forEach((node, index) => {
      node.style.fontSize = `${(sizes[index] ?? 16) * 2}px`
    })
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}

async function expectContained(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  )
  // Un overflow oculto no debe hacer pasar la prueba: comprobar el contenido visible de cada rótulo.
  const clipped = await page.locator('nav[aria-label="Principal"] .nav-label:visible').evaluateAll((labels) =>
    labels.flatMap((label) => {
      const range = document.createRange()
      range.selectNodeContents(label)
      const text = range.getBoundingClientRect()
      const link = label.closest('a')?.getBoundingClientRect()
      return link &&
        (text.left < link.left - 1 ||
          text.right > link.right + 1 ||
          text.top < link.top - 1 ||
          text.bottom > link.bottom + 1)
        ? [label.textContent]
        : []
    }),
  )
  expect(clipped).toEqual([])
}

for (const theme of ['light', 'dark'] as const) {
  test(`reflujo y destinos completos al 100% y 200%, tema ${theme}`, async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'saldo-theme', value: theme, url: baseURL as string }])
    for (const route of ROUTES) {
      await page.goto(route)
      await expectContained(page)
      await enlargeText(page)
      await expectContained(page)
      const cramped = await page.locator('.account-meta, .movement-text').evaluateAll((nodes) =>
        nodes
          .filter((node) => node.getBoundingClientRect().width < Number.parseFloat(getComputedStyle(node).fontSize) * 8)
          .map((node) => ({
            text: node.textContent,
            width: node.getBoundingClientRect().width,
            font: getComputedStyle(node).fontSize,
          })),
      )
      expect(cramped, 'Los nombres necesitan espacio de lectura con texto ampliado').toEqual([])
      const nav = page.getByRole('navigation', { name: 'Principal' }).filter({ visible: true })
      await nav
        .getByRole('link', { name: 'Más', exact: true })
        .or(nav.getByRole('link', { name: 'Metas', exact: true }))
        .click()
      await expect(page).toHaveURL(/\/(mas|metas)$/)
      await expect(page.getByRole('heading', { level: 1, name: /^(Más|Metas)$/ })).toBeVisible()
    }
  })

  test(`importes extremos conservan todos los dígitos y su tamaño, tema ${theme}`, async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'saldo-theme', value: theme, url: baseURL as string }])
    // Aislar las muestras de layout de la hidratación que restaura la demo SSR.
    await page.route(/\/_next\/.*\.js(?:\?|$)/, (route) => route.abort())
    const reader = demoReader()
    const overview = await reader.overview()
    if (!overview.ok) throw new Error('fixture sintético no disponible')
    const max = '9'.repeat(78)
    const values = [
      AggregateMoneySchema.parse({ unit: 'CLP', scale: 0, minor: max }),
      AggregateMoneySchema.parse({ unit: 'CLF', scale: 4, minor: `-${max}` }),
    ]
    for (const value of values) {
      const data = OverviewSchema.parse({ ...overview.value, free: { state: 'known', value } })
      await page.goto('/')
      await page.locator('.availability').evaluate(
        (node, html) => {
          node.outerHTML = html
        },
        renderToStaticMarkup(createElement(Available, { overview: data, detailed: false })),
      )
      const amount = page.locator('.available-amount .amount')
      const initialSize = await amount.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize))
      for (const scale of [1, 2]) {
        if (scale === 2) await enlargeText(page)
        await expect(amount).toHaveText(formatMoney(value))
        expect(await amount.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(
          initialSize * scale,
          4,
        )
        await expectContained(page)
      }
      await page.goto('/cuentas')
      await page.locator('.portfolio-amount .amount').evaluate((node, text) => {
        node.textContent = text
      }, formatMoney(value))
      await expectContained(page)
      await enlargeText(page)
      await expectContained(page)
    }
    const value = MoneySchema.parse({ unit: 'CLP', scale: 0, minor: '-9223372036854775807' })
    for (const route of ['/cuentas', '/movimientos']) {
      await page.goto(route)
      await page
        .locator('.amount')
        .first()
        .evaluate((node, text) => {
          node.textContent = text
        }, formatMoney(value))
      await expect(
        page
          .locator('.amount')
          .filter({ hasText: formatMoney(value) })
          .first(),
      ).toBeVisible()
      await expectContained(page)
      await enlargeText(page)
      await expectContained(page)
    }
  })
}

test('volver a recientes solo retira el cursor y conserva cada filtro', async ({ page }) => {
  const filters = new URLSearchParams({
    accountId: '00000000-0000-4000-8001-000000000001',
    status: 'confirmed',
    from: '2026-11-01',
    to: '2026-12-12',
    search: 'arriendo',
  })
  await page.goto(`/movimientos?${filters}&cursor=15`)
  await page.getByRole('link', { name: 'Volver a los más recientes' }).click()
  await expect(page).toHaveURL(new RegExp(`\\?${filters.toString()}$`))
  await expect(page.getByRole('searchbox', { name: 'Buscar' })).toHaveValue('arriendo')
  await page.getByRole('button', { name: /^Filtros/ }).click()
  await expect(page.locator('#filter-account')).toHaveValue(filters.get('accountId') as string)
  await expect(page.locator('#filter-status')).toHaveValue('confirmed')
  await expect(page.locator('#filter-from')).toHaveValue('2026-11-01')
  await expect(page.locator('#filter-to')).toHaveValue('2026-12-12')
})

test('theme-color cambia sin recarga y Automático sigue al sistema', async ({ page }) => {
  await page.goto('/configuracion')
  await page.getByText('Oscuro', { exact: true }).click()
  await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute('content', '#151a17')
  await page.getByText('Claro', { exact: true }).click()
  await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute('content', '#ffffff')
  await page.getByText('Automático', { exact: true }).click()
  const metas = page.locator('meta[name="theme-color"]')
  await expect(metas).toHaveCount(2)
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    expect(
      await metas.evaluateAll((nodes) =>
        nodes
          .filter((node) => matchMedia(node.getAttribute('media') ?? '').matches)
          .map((node) => node.getAttribute('content')),
      ),
    ).toEqual([scheme === 'dark' ? '#151a17' : '#ffffff'])
  }
  await page
    .getByRole('navigation', { name: 'Principal' })
    .filter({ visible: true })
    .getByRole('link', { name: /Inicio/ })
    .click()
  await expect(metas).toHaveCount(2)
  await page.reload()
  await expect(metas).toHaveCount(2)
})
