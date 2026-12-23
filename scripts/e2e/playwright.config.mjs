/**
 * The westpeek.ventures forms matrix: four browsers a founder or LP really uses.
 *   Local (CI, every PR touching the forms): `npm run e2e:forms` builds the site and runs it against
 *     scripts/e2e/server.mjs (the real handler, outside world stubbed).
 *   Live: `E2E_BASE=https://<preview>.pages.dev E2E_TEST_EMAIL=<her test inbox> npm run e2e:forms:live`
 *     (headed). Real TEST submissions only for the cells in E2E_REAL_SENDS (the per-IP daily caps);
 *     every other cell runs on the live page with the final POST answered in the browser.
 */
import { defineConfig, devices } from '@playwright/test';

const LIVE = process.env.E2E_BASE || '';
const PORT = Number(process.env.E2E_PORT || 4317);

export default defineConfig({
  testDir: '.',
  testMatch: 'forms.spec.mjs',
  outputDir: '../../test-results/e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: '../../test-results/e2e/report.json' }]],
  use: {
    baseURL: LIVE || `http://127.0.0.1:${PORT}`,
    screenshot: 'on',
    headless: !LIVE || process.env.E2E_HEADLESS === '1'
  },
  projects: [
    { name: 'iphone-safari', use: { ...devices['iPhone 13'] } },
    { name: 'android-chrome', use: { ...devices['Pixel 7'] } },
    { name: 'desktop-chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'desktop-firefox', use: { ...devices['Desktop Firefox'] } }
  ],
  webServer: LIVE ? undefined : {
    command: 'node scripts/e2e/server.mjs',
    cwd: '../..',
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    env: { E2E_PORT: String(PORT) }
  }
});
