// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createMemoryHistory } from 'vue-router'

import { bindChunkRecovery } from '@/readiness/chunk-recovery'
import { createAppRouter } from '@/router'

/** The global load-failure path (MR A2): only a missing app file asks for a Reload. */
function preloadError(payload: unknown): Event {
  return Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload })
}

describe('bindChunkRecovery', () => {
  it('reports a chunk that failed to load, and nothing for a module that loaded and threw', () => {
    let reports = 0
    const stop = bindChunkRecovery(window, createAppRouter(createMemoryHistory()), () => {
      reports += 1
    })
    window.dispatchEvent(preloadError(new TypeError('Cannot read properties of undefined')))
    window.dispatchEvent(preloadError(new Error('Unexpected token in module evaluation')))
    expect(reports).toBe(0)
    window.dispatchEvent(
      preloadError(new TypeError('Failed to fetch dynamically imported module: /assets/a.js')),
    )
    window.dispatchEvent(preloadError(new Error('Unable to preload CSS for /assets/a.css')))
    expect(reports).toBe(2)
    stop()
    window.dispatchEvent(
      preloadError(new TypeError('Failed to fetch dynamically imported module: /assets/b.js')),
    )
    expect(reports).toBe(2)
  })
})
