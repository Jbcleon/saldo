import { defineConfig, devices } from '@playwright/test'

const baseURL = 'http://localhost:3100'

// Saldo se instala como PWA en equipos Apple: WebKit es el motor de referencia.
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  // Fuera de CI, dos procesos: más ralentizan el equipo y hacen vencer pruebas que están bien.
  ...(process.env.CI ? {} : { workers: 2 }),
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL, locale: 'es-CL', timezoneId: 'America/Santiago', trace: 'on-first-retry' },
  projects: [
    { name: 'mac', use: { ...devices['Desktop Safari'] } },
    { name: 'ipad', use: { ...devices['iPad Pro 11'] } },
    { name: 'iphone', use: { ...devices['iPhone 15'] } },
  ],
  webServer: { command: 'pnpm start --port 3100', url: baseURL, reuseExistingServer: false },
})
