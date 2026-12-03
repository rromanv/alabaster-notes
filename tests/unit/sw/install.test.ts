import { BUILD_A, BUILD_B, BUILD_C, installOptions, url, workerHarness } from './harness'

import { describe, expect, it } from 'vitest'

import { COMPLETE_MARKER_PATH, parseShellCacheName } from '@/sw/cache-names'
import { activateBuild, findPublishedCache, installBuild, PrecacheRejected } from '@/sw/install'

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

  it('never deletes a newer build, and deletes nothing without a published cache', async () => {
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
