import { expect, test, type APIResponse } from '@playwright/test'

import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * The API under real `wrangler dev` (PLAN.md §10.3): Workers Static Assets serve the A1 build,
 * `run_worker_first` sends the reserved paths to the Worker, and `_headers` applies to assets.
 */

const RESERVED = ['/api', '/api/unknown', '/cdn-cgi', '/cdn-cgi/x']

async function expectJsonError(response: APIResponse, status: number, code: string): Promise<void> {
  expect(response.status()).toBe(status)
  expect(response.headers()['content-type']).toBe('application/json; charset=utf-8')
  expect(response.headers()['cache-control']).toBe('no-store')
  const body = (await response.json()) as { error: { code: string } }
  expect(body.error.code).toBe(code)
}

async function expectAppShell(response: APIResponse): Promise<void> {
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toContain('text/html')
  expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(response.headers()['x-content-type-options']).toBe('nosniff')
  expect(await response.text()).toContain('<div id="app"')
}

test.describe.configure({ mode: 'serial' })

for (const env of ['production', 'preview'] as const) {
  test.describe(`wrangler dev with ${env} configuration`, () => {
    let dev: WranglerDev

    test.beforeAll(async () => {
      dev = await startWranglerDev({ name: env, env, assets: BUILD_A.dir })
    })

    test.afterAll(async () => {
      await dev.stop()
    })

    test('the mock header is not honored', async ({ request }) => {
      const response = await request.get(`${dev.origin}/api/me`, {
        headers: { 'X-Test-Identity': 'alice' },
      })
      await expectJsonError(response, 401, 'AUTH_REQUIRED')
    })

    test('reserved paths are JSON (even with Accept: text/html) and the app shell carries _headers CSP', async ({
      request,
      page,
    }) => {
      for (const path of RESERVED) {
        const response = await request.get(`${dev.origin}${path}`, {
          headers: { Accept: 'text/html' },
        })
        expect(response.headers()['content-type']).toBe('application/json; charset=utf-8')
        expect(response.headers()['cache-control']).toBe('no-store')
        expect(await response.text()).not.toContain('<div id="app"')
      }
      if (env === 'production') {
        const navigation = await page.goto(`${dev.origin}/api/unknown`)
        expect(navigation?.headers()['content-type']).toBe('application/json; charset=utf-8')
      }
      await expectAppShell(await request.get(`${dev.origin}/library`))
    })
  })
}
