import { join } from 'node:path'

import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { COMPATIBILITY_DATE } from './support/paths'
import { currentRun } from './support/run'

/** The Wrangler-bundled bootstrap Worker in workerd (PLAN.md §4, §12 B). */
describe('bootstrap Worker in workerd', () => {
  let mf: Miniflare

  beforeAll(async () => {
    mf = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            name: 'bootstrap',
            modules: true,
            scriptPath: join(currentRun().bootstrapBuildDir, 'index.js'),
            compatibilityDate: COMPATIBILITY_DATE,
          },
        ],
      }),
    )
    await mf.ready
  })

  afterAll(async () => {
    await mf.dispose()
  })

  const methods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']
  const paths = ['/', '/library', '/api/me', '/assets/x.js', '/cdn-cgi/x', '/sw.js']

  it('denies every method and path with no content', async () => {
    for (const method of methods) {
      for (const path of paths) {
        const label = `${method} ${path}`
        const response = await mf.dispatchFetch(
          `https://alabaster-notes.example.workers.dev${path}`,
          { method },
        )
        expect.soft(response.status, label).toBe(403)
        expect.soft(response.headers.get('Cache-Control'), label).toBe('no-store')
        const body = await response.text()
        expect.soft(body, label).toBe(method === 'HEAD' ? '' : 'Not available.')
      }
    }
  })
})
