import { describe, expect, it, vi } from 'vitest'

import { estimateStorage, requestPersistence } from '@/readiness/storage'

/** Storage persistence and estimate (PLAN.md §6.1, OFF-04): informational, never thrown. */
describe('requestPersistence', () => {
  it('reports an existing grant without asking again', async () => {
    const persist = vi.fn(() => Promise.resolve(true))
    const result = await requestPersistence({ persisted: () => Promise.resolve(true), persist })
    expect(result).toEqual({ persisted: true })
    expect(persist).not.toHaveBeenCalled()
  })

  it('asks once when not yet persisted, and reports a grant', async () => {
    const persist = vi.fn(() => Promise.resolve(true))
    const result = await requestPersistence({ persisted: () => Promise.resolve(false), persist })
    expect(result).toEqual({ persisted: true })
    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('reports a denial', async () => {
    const result = await requestPersistence({
      persisted: () => Promise.resolve(false),
      persist: () => Promise.resolve(false),
    })
    expect(result).toEqual({ persisted: false })
  })

  it.each([
    ['no StorageManager', undefined],
    ['no persist()', { persisted: () => Promise.resolve(false) }],
    ['no persisted()', { persist: () => Promise.resolve(true) }],
  ])('has no answer with %s', async (_label, storage) => {
    expect(await requestPersistence(storage)).toEqual({ persisted: null })
  })

  it('has no answer when the browser throws', async () => {
    const result = await requestPersistence({
      persisted: () => Promise.reject(new DOMException('denied', 'SecurityError')),
      persist: () => Promise.resolve(true),
    })
    expect(result).toEqual({ persisted: null })
  })
})

describe('estimateStorage', () => {
  it('reports usage and quota', async () => {
    const estimate = () => Promise.resolve({ usage: 1_024, quota: 1_048_576 })
    expect(await estimateStorage({ estimate })).toEqual({ usage: 1_024, quota: 1_048_576 })
  })

  it.each([
    ['no StorageManager', undefined],
    ['no estimate()', {}],
    ['a partial estimate', { estimate: () => Promise.resolve({ usage: 5 }) }],
    ['a throwing estimate', { estimate: () => Promise.reject(new Error('unavailable')) }],
  ])('returns null with %s', async (_label, storage) => {
    expect(await estimateStorage(storage)).toBeNull()
  })
})
