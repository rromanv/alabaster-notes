import {
  BUILD_A,
  BUILD_B,
  BUILD_C,
  installOptions,
  navigation,
  url,
  workerHarness,
} from './harness'

import { describe, expect, it } from 'vitest'

import { COMPLETE_MARKER_PATH, parseShellCacheName } from '@/sw/cache-names'
import {
  activateAndClaim,
  activateBuild,
  createActiveCacheResolver,
  findPublishedCache,
  installBuild,
  PrecacheRejected,
} from '@/sw/install'
import { precacheStatus } from '@/sw/messages'
import { routeFetch } from '@/sw/routing'

import { FakeCacheStorage } from '../../support/cache-storage'

async function cacheContents(storage: FakeCacheStorage, name: string): Promise<string[]> {
  const cache = storage.caches.get(name)
  return cache === undefined ? [] : (await cache.keys()).map((request) => request.url).sort()
}

function shellNames(storage: FakeCacheStorage): string[] {
  return [...storage.caches.keys()].filter((name) => parseShellCacheName(name) !== null).sort()
}

describe('install', () => {
  it('fills only a fresh staging cache for this build, marker last, with integrity', async () => {
    const a = workerHarness(BUILD_A, 'a')
    const name = await installBuild(installOptions(a))
    expect(parseShellCacheName(name)?.buildId).toBe(BUILD_A)
    expect(shellNames(a.storage)).toEqual([name])
    expect(await cacheContents(a.storage, name)).toEqual(
      [...a.index.entries().map(([, key]) => key), url(COMPLETE_MARKER_PATH)].sort(),
    )
    // Every fetch carried its entry's integrity.
    expect(a.server.integrities.every((value) => value?.startsWith('sha384-'))).toBe(true)
    expect(
      await findPublishedCache(a.storage.asCacheStorage(), BUILD_A, url('/').slice(0, -1)),
    ).toBe(name)
    // The completion marker is the final write, after every entry (PLAN.md §17 A2).
    const puts = a.storage.caches.get(name)?.putOrder ?? []
    expect(puts.at(-1)).toBe(url(COMPLETE_MARKER_PATH))
    expect(puts.filter((key) => key === url(COMPLETE_MARKER_PATH))).toHaveLength(1)
    expect(puts).toHaveLength(a.index.entries().length + 1)
  })

  it('never uses an interrupted newer attempt of the same build that has no marker (A2)', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const caches = storage.asCacheStorage()
    const complete = await installBuild(installOptions(a, 1_000))
    // A later attempt of the same build was interrupted: some entries, no marker.
    const interrupted = `alabaster-shell-${BUILD_A}--000000000009000-99999999`
    const partial = await storage.open(interrupted)
    await partial.put(
      a.index.cacheKeyFor(url('/')) ?? '',
      new Response('<!doctype html><title>partial</title>', {
        headers: { 'content-type': 'text/html' },
      }),
    )

    expect(await findPublishedCache(caches, BUILD_A, a.ctx.origin)).toBe(complete)
    expect(await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })).toBe(complete)
    // A fresh worker (new resolver) also resolves the complete attempt.
    const ctx = { ...a.ctx, activeCache: createActiveCacheResolver(caches, BUILD_A, a.ctx.origin) }
    expect((await precacheStatus('n', ctx)).missing).toBe(0)
    a.server.offline = true
    const response = await routeFetch(navigation('/library'), ctx)
    expect(await response?.text()).toBe(a.files['/'])
    expect(shellNames(storage)).toContain(complete)
  })

  it('deletes only its own attempt after a failure that follows earlier successful puts', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const published = await installBuild(installOptions(a))
    const before = await cacheContents(storage, published)

    const b = workerHarness(BUILD_B, 'b', storage)
    // The last entry fails, after the earlier entries were stored.
    b.server.serve('/manifest.webmanifest', 'substituted bytes')
    await expect(installBuild(installOptions(b, 5_000))).rejects.toThrow(TypeError)
    expect(shellNames(storage)).toEqual([published])
    expect(await cacheContents(storage, published)).toEqual(before)
    expect(storage.deleted).toHaveLength(1)
    expect(parseShellCacheName(storage.deleted[0] ?? '')?.buildId).toBe(BUILD_B)
  })

  it('rejects a guard failure (redirected response) the same way', async () => {
    const b = workerHarness(BUILD_B, 'b')
    b.server.serve('/assets/index-b.js', 'console.log("b")', { redirected: true })
    await expect(installBuild(installOptions(b))).rejects.toThrow(PrecacheRejected)
    expect(shellNames(b.storage)).toEqual([])
  })

  it('keeps the active cache intact when a reinstall of the same build fails', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const published = await installBuild(installOptions(a))
    await activateBuild({
      buildId: BUILD_A,
      origin: a.ctx.origin,
      caches: storage.asCacheStorage(),
    })
    const before = await cacheContents(storage, published)

    a.server.fail('/assets/index-a.css')
    await expect(installBuild(installOptions(a, 9_000))).rejects.toThrow()
    expect(shellNames(storage)).toEqual([published])
    expect(await cacheContents(storage, published)).toEqual(before)
    expect(await a.ctx.activeCache()).not.toBeNull()
  })

  it('removes a stale incomplete attempt of the same build at the next install', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const stale = `alabaster-shell-${BUILD_A}--000000000000001-deadbeef`
    await storage.open(stale)
    const name = await installBuild(installOptions(a))
    expect(shellNames(storage)).toEqual([name])
    expect(storage.deleted).toEqual([stale])
  })
})

describe('activate', () => {
  it('handles three overlapping generations: A active, B waiting, C installing', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const b = workerHarness(BUILD_B, 'b', storage)
    const c = workerHarness(BUILD_C, 'c', storage)

    const cacheA = await installBuild(installOptions(a, 1_000))
    await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })
    const cacheB = await installBuild(installOptions(b, 2_000))
    // C is mid-install: its staging cache exists but has no completion marker yet.
    const cacheC = `alabaster-shell-${BUILD_C}--000000000003000-abcdef01`
    const staging = await storage.open(cacheC)
    await staging.put(url('/'), new Response(c.files['/']))

    expect(await activateBuild({ buildId: BUILD_B, origin: b.ctx.origin, caches })).toBe(cacheB)
    expect(shellNames(storage)).toEqual([cacheB, cacheC].sort())
    expect(storage.deleted).toEqual([cacheA])
    expect(await cacheContents(storage, cacheC)).toEqual([url('/')])
  })

  it('publishes the newest complete attempt and deletes superseded attempts of its build', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const first = await installBuild(installOptions(a, 1_000))
    const second = await installBuild(installOptions(a, 2_000))
    expect(
      await activateBuild({
        buildId: BUILD_A,
        origin: a.ctx.origin,
        caches: storage.asCacheStorage(),
      }),
    ).toBe(second)
    expect(shellNames(storage)).toEqual([second])
    expect(storage.deleted).toEqual([first])
  })

  it('deletes nothing when this build has no published cache (for example after a rollback)', async () => {
    const storage = new FakeCacheStorage()
    const b = workerHarness(BUILD_B, 'b', storage)
    const cacheB = await installBuild(installOptions(b))
    // An older build activating (for example after a rollback) leaves B alone.
    expect(
      await activateBuild({
        buildId: BUILD_A,
        origin: b.ctx.origin,
        caches: storage.asCacheStorage(),
      }),
    ).toBeNull()
    expect(shellNames(storage)).toEqual([cacheB])
    expect(storage.deleted).toEqual([])
  })

  it('leaves non-shell caches alone', async () => {
    const storage = new FakeCacheStorage()
    await storage.open('someone-else')
    const a = workerHarness(BUILD_A, 'a', storage)
    await installBuild(installOptions(a))
    await activateBuild({
      buildId: BUILD_A,
      origin: a.ctx.origin,
      caches: storage.asCacheStorage(),
    })
    expect(storage.caches.has('someone-else')).toBe(true)
  })
})

/** Builds that share a second, or come from a build machine whose clock runs behind. */
const SAME_SECOND_HIGH = '20260101000001-ffffffff'
const SAME_SECOND_LOW = '20260101000001-00000001'
const SKEWED_BEHIND = '20250101000000-00000002'

describe('activation order uses this device’s install order, not BUILD_ID (PR Council R1)', () => {
  it('keeps a same-second build that is still installing when the waiting build activates', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const b = workerHarness(SAME_SECOND_HIGH, 'b', storage)
    const cacheB = await installBuild(installOptions(b, 2_000))
    // C started installing after B (attempt 3000), though its BUILD_ID sorts lower.
    const c = workerHarness(SAME_SECOND_LOW, 'c', storage)
    const stagingC = `alabaster-shell-${SAME_SECOND_LOW}--000000000003000-abcdef01`
    await (await storage.open(stagingC)).put(url('/'), new Response(c.files['/']))

    expect(await activateBuild({ buildId: SAME_SECOND_HIGH, origin: b.ctx.origin, caches })).toBe(
      cacheB,
    )
    expect(shellNames(storage)).toEqual([cacheB, stagingC].sort())
    expect(storage.deleted).toEqual([])
  })

  it('replaces the previous build even when the new BUILD_ID sorts earlier (skewed clock)', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const cacheA = await installBuild(installOptions(a, 1_000))
    await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })
    const next = workerHarness(SKEWED_BEHIND, 'n', storage)
    const cacheNext = await installBuild(installOptions(next, 2_000))

    expect(await activateBuild({ buildId: SKEWED_BEHIND, origin: next.ctx.origin, caches })).toBe(
      cacheNext,
    )
    expect(shellNames(storage)).toEqual([cacheNext])
    expect(storage.deleted).toEqual([cacheA])
  })

  it('deletes an abandoned attempt of any build that started before the active one', async () => {
    const storage = new FakeCacheStorage()
    const abandoned = `alabaster-shell-${SAME_SECOND_LOW}--000000000000500-deadbeef`
    await storage.open(abandoned)
    const a = workerHarness(BUILD_A, 'a', storage)
    const cacheA = await installBuild(installOptions(a, 1_000))
    await activateBuild({
      buildId: BUILD_A,
      origin: a.ctx.origin,
      caches: storage.asCacheStorage(),
    })
    expect(shellNames(storage)).toEqual([cacheA])
  })
})

describe('activation order ignores this device’s clock (PR Council R2)', () => {
  it('keeps a later install whose attempt time is earlier (the clock moved backwards)', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const cacheA = await installBuild(installOptions(a, 1_000))
    await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })
    const b = workerHarness(BUILD_B, 'b', storage)
    const cacheB = await installBuild(installOptions(b, 2_000))
    // C installs after B, but the device clock was set back before it started.
    const c = workerHarness(BUILD_C, 'c', storage)
    const cOptions = installOptions(c, 1_999)
    let activated: string | null = null
    const cacheC = await installBuild({
      ...cOptions,
      fetch: async (request: Request) => {
        // B's activation runs while C is still staging.
        activated ??= await activateBuild({ buildId: BUILD_B, origin: b.ctx.origin, caches })
        return cOptions.fetch(request)
      },
    })

    expect(activated).toBe(cacheB)
    expect(shellNames(storage)).toEqual([cacheB, cacheC].sort())
    expect(storage.deleted).toEqual([cacheA])
    expect(await findPublishedCache(caches, BUILD_C, c.ctx.origin)).toBe(cacheC)
  })

  it('keeps a later install that shares the same attempt time and sorts lower', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const b = workerHarness(BUILD_B, 'b', storage)
    const cacheB = await installBuild(installOptions(b, 2_000))
    const c = workerHarness(BUILD_C, 'c', storage)
    const stagingC = `alabaster-shell-${BUILD_C}--000000000002000-00000000`
    await (await storage.open(stagingC)).put(url('/'), new Response(c.files['/']))

    expect(await activateBuild({ buildId: BUILD_B, origin: b.ctx.origin, caches })).toBe(cacheB)
    expect(shellNames(storage)).toEqual([cacheB, stagingC].sort())
    expect(storage.deleted).toEqual([])
  })

  it('publishes the most recently created complete attempt, whatever its attempt time', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const first = await installBuild(installOptions(a, 5_000))
    const second = await installBuild({ ...installOptions(a, 1_000), randomHex: () => '12345678' })
    const caches = storage.asCacheStorage()
    expect(await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })).toBe(second)
    expect(shellNames(storage)).toEqual([second])
    expect(storage.deleted).toEqual([first])
  })

  it('never recreates a cache deleted while attempts are being checked', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const published = await installBuild(installOptions(a, 1_000))
    const gone = `alabaster-shell-${BUILD_A}--000000000009000-deadbeef`
    const listing = Object.assign(Object.create(storage) as FakeCacheStorage, {
      // The listing still names a newer attempt that was deleted just after it was taken.
      keys: async () => [...(await storage.keys()), gone],
    })
    expect(await findPublishedCache(listing.asCacheStorage(), BUILD_A, a.ctx.origin)).toBe(
      published,
    )
    expect(storage.caches.has(gone)).toBe(false)
  })
})

describe('a Try Again repair never moves the activation cutoff (PR Council R3)', () => {
  it('a rollback worker activating keeps an install that started before a later repair', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const b = workerHarness(BUILD_B, 'b', storage)
    const c = workerHarness(BUILD_C, 'c', storage)
    const original = await installBuild(installOptions(a, 1_000)) // A, active
    await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })
    const cacheB = await installBuild(installOptions(b, 2_000)) // B, waiting
    // A rollback: A's script again installs (replacing B as the waiting worker).
    const rollback = await installBuild({
      ...installOptions(a, 3_000),
      randomHex: () => '0000000b',
    })
    // C starts installing, then the active A stages a fresh copy through Try Again.
    const cOptions = installOptions(c, 4_000)
    const during: { repair?: string; activated?: string | null } = {}
    const cacheC = await installBuild({
      ...cOptions,
      fetch: async (request: Request) => {
        if (during.repair === undefined) {
          during.repair = await installBuild({
            ...installOptions(a, 5_000),
            randomHex: () => '0000000c',
            reason: 'repair',
          })
          // The rollback worker activates while C is still staging.
          during.activated = await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })
        }
        return cOptions.fetch(request)
      },
    })

    const { repair = '', activated } = during
    expect(activated).toBe(repair) // the newest complete attempt serves
    expect(storage.deleted).toEqual([original, cacheB])
    expect(shellNames(storage)).toEqual([rollback, cacheC, repair].sort())
    expect(await findPublishedCache(caches, BUILD_C, c.ctx.origin)).toBe(cacheC)
  })

  it('with only a repair attempt of this build left, activation deletes nothing', async () => {
    const storage = new FakeCacheStorage()
    const caches = storage.asCacheStorage()
    const b = workerHarness(BUILD_B, 'b', storage)
    const cacheB = await installBuild(installOptions(b, 1_000))
    const a = workerHarness(BUILD_A, 'a', storage)
    const repaired = await installBuild({ ...installOptions(a, 2_000), reason: 'repair' })
    expect(await activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches })).toBe(repaired)
    expect(storage.deleted).toEqual([])
    expect(shellNames(storage)).toEqual([cacheB, repaired].sort())
  })

  it('records why each attempt was staged in its completion marker', async () => {
    const a = workerHarness(BUILD_A, 'a')
    const installed = await installBuild(installOptions(a, 1_000))
    const repaired = await installBuild({ ...installOptions(a, 2_000), reason: 'repair' })
    const marker = async (name: string): Promise<unknown> =>
      (await a.storage.caches.get(name)?.match(url(COMPLETE_MARKER_PATH)))?.json()
    expect(await marker(installed)).toMatchObject({ buildId: BUILD_A, reason: 'install' })
    expect(await marker(repaired)).toMatchObject({ buildId: BUILD_A, reason: 'repair' })
  })

  it('a completeness check never recreates a cache deleted between its checks', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    const published = await installBuild(installOptions(a, 1_000))
    const gone = `alabaster-shell-${BUILD_A}--000000000009000-deadbeef`
    await storage.open(gone)
    const racing = Object.assign(Object.create(storage) as FakeCacheStorage, {
      // The cache is deleted right after whichever lookup reaches it first.
      has: async (name: string) => {
        const present = storage.caches.has(name)
        if (name === gone) await storage.delete(gone)
        return present
      },
      match: async (request: RequestInfo | URL, options: MultiCacheQueryOptions = {}) => {
        const found = await storage.match(request, options)
        if (options.cacheName === gone) await storage.delete(gone)
        return found
      },
    })
    expect(await findPublishedCache(racing.asCacheStorage(), BUILD_A, a.ctx.origin)).toBe(published)
    expect(storage.caches.has(gone)).toBe(false)
  })
})

describe('an install proves its own cache is still published', () => {
  it('fails, and reports no success, when its staging cache was deleted mid-install', async () => {
    const storage = new FakeCacheStorage()
    const c = workerHarness(BUILD_C, 'c', storage)
    const options = installOptions(c)
    const deleting = {
      ...options,
      fetch: async (request: Request) => {
        // Another worker's activation (or eviction) removes this attempt's cache.
        for (const name of shellNames(storage)) await storage.delete(name)
        return options.fetch(request)
      },
    }
    await expect(installBuild(deleting)).rejects.toThrow(PrecacheRejected)
    expect(shellNames(storage)).toEqual([])
  })
})

describe('CacheStorage errors never block the worker', () => {
  it('activation with failing CacheStorage rejects, and leaves every cache in place', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    await installBuild(installOptions(a))
    const before = shellNames(storage)
    const failing = Object.assign(Object.create(storage) as FakeCacheStorage, {
      keys: () => Promise.reject(new DOMException('busy', 'UnknownError')),
    })
    await expect(
      activateBuild({ buildId: BUILD_A, origin: a.ctx.origin, caches: failing.asCacheStorage() }),
    ).rejects.toBeDefined()
    expect(shellNames(storage)).toEqual(before)
  })

  it('the activate step still claims windows when clean-up fails (R7)', async () => {
    const storage = new FakeCacheStorage()
    const a = workerHarness(BUILD_A, 'a', storage)
    await installBuild(installOptions(a))
    const failing = Object.assign(Object.create(storage) as FakeCacheStorage, {
      keys: () => Promise.reject(new DOMException('busy', 'UnknownError')),
    })
    let claims = 0
    await activateAndClaim(
      { buildId: BUILD_A, origin: a.ctx.origin, caches: failing.asCacheStorage() },
      () => {
        claims += 1
        return Promise.resolve()
      },
    )
    expect(claims).toBe(1)
  })
})
