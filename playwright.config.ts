import { cpus } from 'node:os'

import { defineConfig } from '@playwright/test'

const isWebKit = process.env.E2E_BROWSER === 'webkit'
const localWorkers = Math.min(4, Math.max(2, Math.floor(cpus().length / 2)))

// File-level parallelism (`fullyParallel: false`): each spec isolates its own Wrangler persist dir,
// ports, Access proxy, and persistent browser profile while preserving sequential test order inside
// stateful specs. `milestone-d-webkit.spec.ts` duplicates Chromium MD-1/MD-3 and runs on WebKit only.
export default defineConfig({
  testDir: 'tests/e2e',
  testIgnore: isWebKit ? [] : ['**/milestone-d-webkit.spec.ts'],
  fullyParallel: false,
  workers: process.env.CI ? 2 : localWorkers,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: { trace: 'retain-on-failure' },
})
