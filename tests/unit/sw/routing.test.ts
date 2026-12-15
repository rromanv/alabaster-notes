import {
  BUILD_A,
  installOptions,
  navigation,
  subresource,
  url,
  workerHarness,
  type WorkerHarness,
} from './harness'

import { describe, expect, it, vi } from 'vitest'

import {
  CHECK_PRECACHE,
  DOWNLOAD_OCR_ASSETS,
  PERFORMING_LOCK,
  PRECACHE_STATUS,
  REMOVE_OCR_ASSETS,
  REPAIR_PRECACHE,
  performingStatusMessage,
  type OcrDownloadProgressMessage,
} from '@/pwa/protocol'
import { OCR_CACHE_NAME } from '@/sw/cache-names'
import { activateBuild, createActiveCacheResolver, installBuild } from '@/sw/install'
import { acceptMessage, precacheStatus, respond } from '@/sw/messages'
import {
  downloadOcrAssets,
  ocrAssetsSnapshot,
  ocrAssetsStatusReply,
  pruneOcrCache,
  removeOcrAssets,
} from '@/sw/ocr-cache'
import { lookup, routeFetch } from '@/sw/routing'

import { browserResponse, sri } from '../../support/responses'

async function installed(): Promise<WorkerHarness> {
  const a = workerHarness(BUILD_A, 'a')
  await installBuild(installOptions(a))
  await activateBuild({
    buildId: BUILD_A,
    origin: a.ctx.origin,
    caches: a.storage.asCacheStorage(),
  })
  a.server.requests.length = 0
  a.server.integrities.length = 0
  return a
}

async function body(response: Promise<Response> | undefined): Promise<string> {
  if (response === undefined) throw new Error('not routed')
  return (await response).text()
}

async function rootKey(a: WorkerHarness): Promise<{ cache: Cache; key: string }> {
  const cache = await a.ctx.activeCache()
  const key = a.index.cacheKeyFor(url('/'))
  if (cache === null || key === undefined) throw new Error('not installed')
  return { cache, key }
}

describe('routing', () => {
  it('matches navigation first, so / and deep links share the cached shell', async () => {
    const a = await installed()
    for (const path of ['/', '/setlists', '/library?x=1', '/never/visited']) {
      expect(await body(routeFetch(navigation(path), a.ctx))).toBe(a.files['/'])
    }
    expect(a.server.requests).toEqual([])
  })

  it('serves manifest assets from the cache by exact URL', async () => {
    const a = await installed()
    expect(await body(routeFetch(subresource('/assets/index-a.js'), a.ctx))).toBe(
      a.files['/assets/index-a.js'],
    )
    // A revisioned entry resolves through its Workbox cache key.
    expect(await body(routeFetch(subresource('/manifest.webmanifest'), a.ctx))).toBe(
      a.files['/manifest.webmanifest'],
    )
    expect(a.server.requests).toEqual([])
  })

  it('leaves reserved paths, other origins, non-GET and unknown URLs to the network', async () => {
    const a = await installed()
    expect(routeFetch(navigation('/api/x'), a.ctx)).toBeUndefined()
    expect(routeFetch(navigation('/cdn-cgi/access/login'), a.ctx)).toBeUndefined()
    expect(routeFetch(subresource('/api'), a.ctx)).toBeUndefined()
    expect(routeFetch(subresource('/assets/index-a.js', { method: 'POST' }), a.ctx)).toBeUndefined()
    expect(routeFetch(subresource('/assets/unknown.js'), a.ctx)).toBeUndefined()
    expect(routeFetch(subresource('/assets/index-a.js?v=2'), a.ctx)).toBeUndefined()
    const foreign = { url: 'https://cdn.example/x.js', method: 'GET', mode: 'cors' } as Request
    expect(routeFetch(foreign, a.ctx)).toBeUndefined()
  })

  it('serves and counts a Vary: Accept entry stored under a different Accept (ignoreVary)', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    const jsKey = a.index.cacheKeyFor(url('/assets/index-a.js')) ?? ''
    const rootKey = a.index.cacheKeyFor(url('/')) ?? ''
    // As a browser may store them: the stored requests carry an Accept header, and the
    // responses vary on it, so a lookup without ignoreVary misses (PR Council R1).
    for (const [key, accept, body, type] of [
      [jsKey, 'application/javascript', a.files['/assets/index-a.js'] ?? '', 'text/javascript'],
      [rootKey, 'text/html', a.files['/'] ?? '', 'text/html'],
    ] as const) {
      await cache?.put(
        new Request(key, { headers: { accept } }),
        new Response(body, { headers: { 'content-type': type, vary: 'Accept' } }),
      )
    }
    a.server.offline = true
    expect(
      await body(routeFetch(subresource('/assets/index-a.js', { accept: '*/*' }), a.ctx)),
    ).toBe(a.files['/assets/index-a.js'])
    expect(await body(routeFetch(navigation('/library'), a.ctx))).toBe(a.files['/'])
    // CHECK_PRECACHE uses the same lookup, so it counts both entries as stored.
    expect((await precacheStatus('vary', a.ctx)).missing).toBe(0)
    expect(a.server.requests).toEqual([])
  })
})

describe('asset handler', () => {
  it('repairs a missing entry with an integrity-checked fetch', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    const key = a.index.cacheKeyFor(url('/assets/index-a.css')) ?? ''
    await cache?.delete(key)
    expect(await body(routeFetch(subresource('/assets/index-a.css'), a.ctx))).toBe(
      a.files['/assets/index-a.css'],
    )
    expect(a.server.integrities).toEqual([sri(a.files['/assets/index-a.css'] ?? '')])
    expect(await cache?.match(key)).toBeDefined()
  })

  it('fails with a network error instead of serving tampered bytes on a miss', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    const key = a.index.cacheKeyFor(url('/assets/index-a.js')) ?? ''
    await cache?.delete(key)
    a.server.serve('/assets/index-a.js', 'console.log("tampered")')
    const response = await routeFetch(subresource('/assets/index-a.js'), a.ctx)
    expect(response?.type).toBe('error')
    expect(await cache?.match(key)).toBeUndefined()
  })
})

describe('navigation handler', () => {
  it('serves a hit without touching the network', async () => {
    const a = await installed()
    expect(await body(routeFetch(navigation('/drafts'), a.ctx))).toBe(a.files['/'])
    expect(a.server.requests).toEqual([])
  })

  it('repairs a miss when the network returns the correct bytes', async () => {
    const a = await installed()
    const { cache, key } = await rootKey(a)
    await cache.delete(key)
    expect(await body(routeFetch(navigation('/settings'), a.ctx))).toBe(a.files['/'])
    expect(a.server.requests).toEqual([url('/')])
    expect(await cache.match(key)).toBeDefined()
    expect((await precacheStatus('n', a.ctx)).missing).toBe(0)
  })

  it('passes substituted HTML through uncached, and the shell stays incomplete', async () => {
    const a = await installed()
    const { cache, key } = await rootKey(a)
    await cache.delete(key)
    // An Access sign-in page (or a newer deployment) answers every navigation.
    const signIn = '<!doctype html><title>sign in</title>'
    a.server.serve('/', signIn, { contentType: 'text/html' })
    a.server.serve('/library', signIn, { contentType: 'text/html' })
    expect(await body(routeFetch(navigation('/library'), a.ctx))).toBe(signIn)
    // The repair attempt (integrity) failed; the pass-through fetched the original request.
    expect(a.server.requests).toEqual([url('/'), url('/library')])
    expect(await cache.match(key)).toBeUndefined()
    expect((await precacheStatus('n', a.ctx)).missing).toBe(1)
  })

  it('passes through to the network when there is no published cache', async () => {
    const a = workerHarness(BUILD_A, 'a')
    a.server.serve('/library', 'from network', { contentType: 'text/html' })
    a.server.serve('/', 'substituted')
    expect(await body(routeFetch(navigation('/library'), a.ctx))).toBe('from network')
  })
})

describe('messages', () => {
  const window = { kind: 'window' }
  const isWindow = (source: unknown) => source === window

  function port(): MessagePort {
    return new MessageChannel().port1
  }

  it('accepts CHECK_PRECACHE from a same-origin window client with a port', () => {
    const accepted = acceptMessage(
      {
        origin: 'https://app.test',
        source: window,
        data: { type: CHECK_PRECACHE, nonce: 'n1' },
        ports: [port()],
      },
      'https://app.test',
      isWindow,
    )
    expect(accepted?.request).toEqual({ type: CHECK_PRECACHE, nonce: 'n1' })
    accepted?.port.close()
  })

  it.each<[string, { origin: string; source: unknown; data: unknown; withPort: boolean }]>([
    [
      'an unknown shape',
      { origin: 'https://app.test', source: window, data: { type: 'NOPE' }, withPort: true },
    ],
    [
      "Workbox's CACHE_URLS",
      {
        origin: 'https://app.test',
        source: window,
        data: { type: 'CACHE_URLS', payload: { urlsToCache: ['/x'] } },
        withPort: true,
      },
    ],
    [
      'a foreign origin',
      {
        origin: 'https://evil.test',
        source: window,
        data: { type: CHECK_PRECACHE, nonce: 'n' },
        withPort: true,
      },
    ],
    [
      'a non-window source',
      {
        origin: 'https://app.test',
        source: {},
        data: { type: CHECK_PRECACHE, nonce: 'n' },
        withPort: true,
      },
    ],
    [
      'a missing port',
      {
        origin: 'https://app.test',
        source: window,
        data: { type: CHECK_PRECACHE, nonce: 'n' },
        withPort: false,
      },
    ],
  ])('ignores %s', (_label, event) => {
    const ports = event.withPort ? [port()] : []
    expect(acceptMessage({ ...event, ports }, 'https://app.test', isWindow)).toBeNull()
    for (const p of ports) p.close()
  })

  it('counts a missing revisioned entry and a non-200 entry', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    expect(await precacheStatus('n1', a.ctx)).toEqual({
      type: PRECACHE_STATUS,
      nonce: 'n1',
      buildId: BUILD_A,
      total: 4,
      missing: 0,
    })
    await cache?.delete(a.index.cacheKeyFor(url('/manifest.webmanifest')) ?? '')
    await cache?.put(
      a.index.cacheKeyFor(url('/assets/index-a.css')) ?? '',
      browserResponse(url('/assets/index-a.css'), '', { status: 404 }),
    )
    expect((await precacheStatus('n2', a.ctx)).missing).toBe(2)
  })

  it('reports every entry missing when nothing is published', async () => {
    const a = workerHarness(BUILD_A, 'a')
    expect(await precacheStatus('n', a.ctx)).toMatchObject({ total: 4, missing: 4 })
  })

  it('accepts REPAIR_PRECACHE from a same-origin window client', () => {
    const accepted = acceptMessage(
      {
        origin: 'https://app.test',
        source: window,
        data: { type: REPAIR_PRECACHE, nonce: 'r1' },
        ports: [port()],
      },
      'https://app.test',
      isWindow,
    )
    expect(accepted?.request).toEqual({ type: REPAIR_PRECACHE, nonce: 'r1' })
    accepted?.port.close()
  })

  it('REPAIR_PRECACHE re-saves missing and non-200 entries with integrity, then reports', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    await cache?.delete(a.index.cacheKeyFor(url('/manifest.webmanifest')) ?? '')
    await cache?.delete(a.index.cacheKeyFor(url('/assets/index-a.js')) ?? '')
    await cache?.put(
      a.index.cacheKeyFor(url('/assets/index-a.css')) ?? '',
      browserResponse(url('/assets/index-a.css'), '', { status: 404 }),
    )
    expect((await precacheStatus('n', a.ctx)).missing).toBe(3)

    const reply = await respond({ type: REPAIR_PRECACHE, nonce: 'r2' }, a.ctx)
    expect(reply).toEqual({
      type: PRECACHE_STATUS,
      nonce: 'r2',
      buildId: BUILD_A,
      total: 4,
      missing: 0,
    })
    expect(a.server.integrities.every((value) => value?.startsWith('sha384-'))).toBe(true)
    expect(a.server.requests).toHaveLength(3)
  })

  it('REPAIR_PRECACHE never stores bytes that fail integrity', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    const key = a.index.cacheKeyFor(url('/assets/index-a.js')) ?? ''
    await cache?.delete(key)
    a.server.serve('/assets/index-a.js', 'console.log("tampered")')
    expect((await respond({ type: REPAIR_PRECACHE, nonce: 'r3' }, a.ctx)).missing).toBe(1)
    expect(await cache?.match(key)).toBeUndefined()
  })

  it('CHECK_PRECACHE never fetches anything', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    await cache?.delete(a.index.cacheKeyFor(url('/assets/index-a.js')) ?? '')
    expect((await respond({ type: CHECK_PRECACHE, nonce: 'c1' }, a.ctx)).missing).toBe(1)
    expect(a.server.requests).toEqual([])
  })
})

describe('recovering from a removed cache', () => {
  function shellNames(a: WorkerHarness): string[] {
    return [...a.storage.caches.keys()].filter((name) => name.startsWith('alabaster-shell-'))
  }

  it('stages a complete fresh attempt when the whole published cache was evicted', async () => {
    const a = await installed()
    const [evicted = ''] = shellNames(a)
    await a.storage.delete(evicted)
    expect(await precacheStatus('n', a.ctx)).toMatchObject({ total: 4, missing: 4 })

    const reply = await respond({ type: REPAIR_PRECACHE, nonce: 'r4' }, a.ctx)
    expect(reply).toMatchObject({ total: 4, missing: 0 })
    expect(a.reinstalls).toBe(1)
    const [fresh = ''] = shellNames(a)
    expect(shellNames(a)).toHaveLength(1)
    expect(fresh).not.toBe(evicted)
    // The fresh attempt is published and serves offline.
    a.server.offline = true
    const shell = await routeFetch(navigation('/library'), a.ctx)
    expect(await shell?.text()).toBe(a.files['/'])
  })

  it('treats a cache whose completion marker disappeared as unpublished, and re-stages it', async () => {
    const a = await installed()
    const [stale = ''] = shellNames(a)
    // The resolver remembers this cache first…
    expect(await a.ctx.activeCache()).not.toBeNull()
    await a.storage.caches.get(stale)?.delete(url('/__alabaster/complete'))
    // …and still re-verifies the marker on the next use.
    expect(await a.ctx.activeCache()).toBeNull()

    expect((await respond({ type: REPAIR_PRECACHE, nonce: 'r5' }, a.ctx)).missing).toBe(0)
    expect(a.reinstalls).toBe(1)
    // The unmarked attempt was removed as stale; only the fresh one remains.
    expect(shellNames(a)).toHaveLength(1)
    expect(shellNames(a)).not.toContain(stale)
  })

  it('shares one fresh attempt between concurrent Try Again requests', async () => {
    const a = await installed()
    await a.storage.delete(shellNames(a)[0] ?? '')
    const replies = await Promise.all([
      respond({ type: REPAIR_PRECACHE, nonce: 'w1' }, a.ctx),
      respond({ type: REPAIR_PRECACHE, nonce: 'w2' }, a.ctx),
    ])
    expect(replies.map((reply) => [reply.nonce, reply.missing])).toEqual([
      ['w1', 0],
      ['w2', 0],
    ])
    expect(a.reinstalls).toBe(1)
    expect(shellNames(a)).toHaveLength(1)
  })

  it('leaves nothing behind when the fresh attempt fails offline', async () => {
    const a = await installed()
    await a.storage.delete(shellNames(a)[0] ?? '')
    a.server.offline = true
    expect((await respond({ type: REPAIR_PRECACHE, nonce: 'r6' }, a.ctx)).missing).toBe(4)
    expect(a.reinstalls).toBe(1)
    expect(shellNames(a)).toEqual([])
  })

  it('never reports nothing missing for a cache deleted during the scan (PR Council R2)', async () => {
    const a = await installed()
    const [published = ''] = shellNames(a)
    const cache = await a.ctx.activeCache()
    if (cache === null) throw new Error('not installed')
    const deleting = Object.assign(Object.create(cache) as Cache, {
      // The held Cache object keeps answering after its name is deleted (eviction).
      match: async (request: RequestInfo | URL, options?: CacheQueryOptions) => {
        await a.storage.delete(published)
        return cache.match(request, options)
      },
    })
    const resolver = a.ctx.activeCache
    let calls = 0
    const status = await precacheStatus('n', {
      ...a.ctx,
      // The scan gets the held object; any later lookup resolves afresh.
      activeCache: async () => (calls++ === 0 ? deleting : resolver()),
    })
    expect(status).toMatchObject({ total: 4, missing: 4 })
  })

  it('rescans when the published attempt changed during the scan, and reports what that one lacks (PR Council R3)', async () => {
    const a = await installed()
    // An older complete attempt of the same build, missing one file.
    const older = `alabaster-shell-${BUILD_A}--000000000000001-01d01d00`
    const olderCache = await a.storage.open(older)
    const newest = shellNames(a).find((name) => name !== older) ?? ''
    for (const request of await (a.storage.caches.get(newest)?.keys() ?? Promise.resolve([]))) {
      if (new URL(request.url).pathname === '/') continue
      const response = await a.storage.caches.get(newest)?.match(request, { ignoreVary: true })
      if (response !== undefined) await olderCache.put(request.url, response)
    }
    // Keep creation order honest: the older attempt must come first.
    const rest = [...a.storage.caches].filter(([name]) => name !== older)
    a.storage.caches.clear()
    a.storage.caches.set(older, olderCache)
    for (const [name, cache] of rest) a.storage.caches.set(name, cache)

    const held = await a.ctx.activeCache()
    if (held === null) throw new Error('not installed')
    const match = held.match.bind(held)
    // The same, named Cache object: the newest attempt goes away mid-scan, so the
    // resolver falls back to `older`, which lacks `/`.
    held.match = async (request: RequestInfo | URL, options?: CacheQueryOptions) => {
      // Only the scan's own lookups (never the resolver's marker check) trigger it.
      const target = typeof request === 'string' ? request : 'url' in request ? request.url : ''
      if (!target.endsWith('/__alabaster/complete')) await a.storage.delete(newest)
      return match(request, options)
    }
    const status = await precacheStatus('n', a.ctx)
    expect(status).toMatchObject({ total: 4, missing: 1 })
  })
})

describe('CacheStorage errors are misses, never failed requests', () => {
  function failingKeys(a: WorkerHarness): WorkerHarness {
    const caches = a.storage.asCacheStorage()
    const broken = Object.assign(Object.create(caches) as CacheStorage, {
      keys: () => Promise.reject(new DOMException('busy', 'UnknownError')),
    })
    return {
      ...a,
      ctx: { ...a.ctx, activeCache: createActiveCacheResolver(broken, a.buildId, a.ctx.origin) },
    }
  }

  it('a navigation still reaches the network when caches.keys() rejects', async () => {
    const a = failingKeys(workerHarness(BUILD_A, 'a'))
    a.server.serve('/library', 'network page', { contentType: 'text/html' })
    a.server.serve('/', 'substituted', { contentType: 'text/html' })
    expect(await body(routeFetch(navigation('/library'), a.ctx))).toBe('network page')
  })

  it('an asset is served by a verified fetch, and a check reports missing instead of hanging', async () => {
    const a = failingKeys(workerHarness(BUILD_A, 'a'))
    expect(await body(routeFetch(subresource('/assets/index-a.js'), a.ctx))).toBe(
      a.files['/assets/index-a.js'],
    )
    expect(await precacheStatus('n', a.ctx)).toMatchObject({ total: 4, missing: 4 })
  })

  it('a transient failure is not remembered: the next lookup finds the published cache', async () => {
    const a = await installed()
    const caches = a.storage.asCacheStorage()
    let fail = true
    const flaky = Object.assign(Object.create(caches) as CacheStorage, {
      keys: () => (fail ? Promise.reject(new DOMException('busy', 'UnknownError')) : caches.keys()),
    })
    const resolve = createActiveCacheResolver(flaky, BUILD_A, a.ctx.origin)
    expect(await resolve()).toBeNull()
    fail = false
    expect(await resolve()).not.toBeNull()
  })

  it('a lookup that throws counts as a miss', async () => {
    const a = await installed()
    const cache = await a.ctx.activeCache()
    const throwing = Object.assign(Object.create(cache) as Cache, {
      match: () => Promise.reject(new DOMException('busy', 'UnknownError')),
    })
    expect(await lookup(throwing, a.index.cacheKeyFor(url('/')) ?? '')).toBeUndefined()
  })
})

describe('opt-in OCR/PDF asset cache (G1 IMP-08, AM1, AM9)', () => {
  const PDF_WORKER_BODY = '// pdf.worker'
  const JBIG2_BODY = 'wasm-jbig2'
  const CORE_WORKER_BODY = '// tesseract.worker'
  const CORE_SIMD_JS_BODY = '// simd core'
  const CORE_SIMD_WASM_BODY = 'wasm-simd'
  const ENG_BODY = 'gz-eng-data'
  const SPA_BODY = 'gz-spa-data'

  const ocrManifest: OcrAssetManifestGlobal = {
    pdfDir: '/ocr/pdf-11111111',
    coreDir: '/ocr/core-22222222',
    langDir: '/ocr/lang-33333333',
    assets: [
      {
        url: '/ocr/pdf-11111111/pdf.worker.min.mjs',
        file: 'ocr/pdf-11111111/pdf.worker.min.mjs',
        integrity: sri(PDF_WORKER_BODY),
        bytes: PDF_WORKER_BODY.length,
        pack: 'pdf',
      },
      {
        url: '/ocr/pdf-11111111/jbig2.wasm',
        file: 'ocr/pdf-11111111/jbig2.wasm',
        integrity: sri(JBIG2_BODY),
        bytes: JBIG2_BODY.length,
        pack: 'pdf',
      },
      {
        url: '/ocr/core-22222222/worker.min.js',
        file: 'ocr/core-22222222/worker.min.js',
        integrity: sri(CORE_WORKER_BODY),
        bytes: CORE_WORKER_BODY.length,
        pack: 'core',
        variant: 'common',
      },
      {
        url: '/ocr/core-22222222/tesseract-core-simd-lstm.js',
        file: 'ocr/core-22222222/tesseract-core-simd-lstm.js',
        integrity: sri(CORE_SIMD_JS_BODY),
        bytes: CORE_SIMD_JS_BODY.length,
        pack: 'core',
        variant: 'simd',
      },
      {
        url: '/ocr/core-22222222/tesseract-core-simd-lstm.wasm',
        file: 'ocr/core-22222222/tesseract-core-simd-lstm.wasm',
        integrity: sri(CORE_SIMD_WASM_BODY),
        bytes: CORE_SIMD_WASM_BODY.length,
        pack: 'core',
        variant: 'simd',
      },
      {
        url: '/ocr/lang-33333333/eng.traineddata.gz',
        file: 'ocr/lang-33333333/eng.traineddata.gz',
        integrity: sri(ENG_BODY),
        bytes: ENG_BODY.length,
        pack: 'eng',
      },
      {
        url: '/ocr/lang-33333333/spa.traineddata.gz',
        file: 'ocr/lang-33333333/spa.traineddata.gz',
        integrity: sri(SPA_BODY),
        bytes: SPA_BODY.length,
        pack: 'spa',
      },
    ],
  }

  async function ocrHarness(): Promise<WorkerHarness> {
    const a = await installed()
    a.server.serve('/ocr/pdf-11111111/pdf.worker.min.mjs', PDF_WORKER_BODY, {
      contentType: 'text/javascript',
    })
    a.server.serve('/ocr/pdf-11111111/jbig2.wasm', JBIG2_BODY, {
      contentType: 'application/wasm',
    })
    a.server.serve('/ocr/core-22222222/worker.min.js', CORE_WORKER_BODY, {
      contentType: 'text/javascript',
    })
    a.server.serve('/ocr/core-22222222/tesseract-core-simd-lstm.js', CORE_SIMD_JS_BODY, {
      contentType: 'text/javascript',
    })
    a.server.serve('/ocr/core-22222222/tesseract-core-simd-lstm.wasm', CORE_SIMD_WASM_BODY, {
      contentType: 'application/wasm',
    })
    a.server.serve('/ocr/lang-33333333/eng.traineddata.gz', ENG_BODY, {
      contentType: 'application/gzip',
    })
    a.server.serve('/ocr/lang-33333333/spa.traineddata.gz', SPA_BODY, {
      contentType: 'application/gzip',
    })
    return {
      ...a,
      ctx: {
        ...a.ctx,
        caches: a.storage.asCacheStorage(),
        ocrManifest,
      },
    }
  }

  const idleGuard = {
    queryLocks: () => Promise.resolve({ held: [], pending: [] }),
    activateWaiting: () => Promise.resolve(),
  }

  it('never precaches /ocr/** during initial install and keeps core/lang read-only in routeFetch', async () => {
    const a = await ocrHarness()
    const caches = a.storage.asCacheStorage()
    expect(await caches.keys()).not.toContain(OCR_CACHE_NAME)

    // Eviction or a stale URL must not silently trigger a network repair.
    for (const path of [
      '/ocr/lang-33333333/eng.traineddata.gz',
      '/ocr/core-22222222/worker.min.js',
      '/ocr/lang-aaaaaaaa/eng.traineddata.gz',
      '/ocr/core-stale/worker.min.js',
    ]) {
      expect((await routeFetch(subresource(path), a.ctx))?.type).toBe('error')
    }
    expect(a.server.requests).toEqual([])
    expect(await caches.keys()).not.toContain(OCR_CACHE_NAME)

    // routeFetch caches pdf pack assets on first verified use.
    expect(await body(routeFetch(subresource('/ocr/pdf-11111111/pdf.worker.min.mjs'), a.ctx))).toBe(
      PDF_WORKER_BODY,
    )
    expect(await caches.keys()).toContain(OCR_CACHE_NAME)
  })

  it('downloads requested packs with SHA-384 verification, serves offline, and removes cleanly', async () => {
    const a = await ocrHarness()
    const caches = a.storage.asCacheStorage()
    const progress: OcrDownloadProgressMessage[] = []

    const done = await downloadOcrAssets(
      {
        type: DOWNLOAD_OCR_ASSETS,
        buildId: BUILD_A,
        nonce: 'dl-1',
        packs: ['pdf', 'core', 'eng'],
        simd: true,
      },
      a.ctx,
      idleGuard,
      ocrManifest,
      (msg) => progress.push(msg),
    )

    expect(done.ok).toBe(true)
    expect(done.status).toMatchObject({ pdf: true, core: true, eng: true, spa: false })
    expect(progress.at(-1)).toMatchObject({ completed: 6, total: 6 })

    // Offline serve from alabaster-ocr-v1 without touching the network.
    a.server.offline = true
    a.server.requests.length = 0
    expect(
      await body(routeFetch(subresource('/ocr/lang-33333333/eng.traineddata.gz'), a.ctx)),
    ).toBe(ENG_BODY)
    expect(await body(routeFetch(subresource('/ocr/pdf-11111111/jbig2.wasm'), a.ctx))).toBe(
      JBIG2_BODY,
    )
    expect(a.server.requests).toEqual([])

    // Removing the last language pack also drops core automatically.
    const afterRemove = await removeOcrAssets(
      { type: REMOVE_OCR_ASSETS, buildId: BUILD_A, nonce: 'rm-1', packs: ['eng'], simd: true },
      caches,
      a.ctx.origin,
      ocrManifest,
    )
    expect(afterRemove).toMatchObject({ pdf: true, core: false, eng: false, spa: false })
  })

  it('rejects Access HTML redirects with atomic rollback and refuses downloads while performing (PERF-08)', async () => {
    const a = await ocrHarness()
    const caches = a.storage.asCacheStorage()

    // Performing lock blocks download cleanly.
    const blocked = await downloadOcrAssets(
      {
        type: DOWNLOAD_OCR_ASSETS,
        buildId: BUILD_A,
        nonce: 'dl-perf',
        packs: ['pdf', 'core', 'eng'],
        simd: true,
      },
      a.ctx,
      {
        queryLocks: () =>
          Promise.resolve({ held: [{ name: PERFORMING_LOCK, mode: 'shared' }], pending: [] }),
        activateWaiting: () => Promise.resolve(),
      },
      ocrManifest,
      () => {},
    )
    expect(blocked).toMatchObject({ ok: false, reason: 'performing' })
    expect(await caches.keys()).not.toContain(OCR_CACHE_NAME)

    // Access sign-in HTML on the last asset rolls back every file written during this download.
    a.server.serve('/ocr/lang-33333333/eng.traineddata.gz', '<html>Sign in</html>', {
      contentType: 'text/html',
    })
    const authFail = await downloadOcrAssets(
      {
        type: DOWNLOAD_OCR_ASSETS,
        buildId: BUILD_A,
        nonce: 'dl-auth',
        packs: ['pdf', 'core', 'eng'],
        simd: true,
      },
      a.ctx,
      idleGuard,
      ocrManifest,
      () => {},
    )
    expect(authFail).toMatchObject({ ok: false, reason: 'auth' })
    expect(authFail.status).toMatchObject({ pdf: false, core: false, eng: false })
    expect(await caches.keys()).not.toContain(OCR_CACHE_NAME)
  })

  it('keeps a failed transfer private and preserves a concurrent PDF first use', async () => {
    const a = await ocrHarness()
    const caches = a.storage.asCacheStorage()
    const cache = await caches.open(OCR_CACHE_NAME)
    const put = cache.put.bind(cache)
    vi.spyOn(cache, 'put').mockImplementation((request, response) => {
      if (typeof request === 'string' && request.endsWith('eng.traineddata.gz'))
        return Promise.reject(new DOMException('quota', 'QuotaExceededError'))
      return put(request, response)
    })
    const original = a.ctx.fetch
    const ctx = {
      ...a.ctx,
      fetch: async (request: Request) => {
        if (request.url.endsWith('eng.traineddata.gz')) {
          expect(
            await ocrAssetsStatusReply('during', true, caches, a.ctx.origin, ocrManifest),
          ).toMatchObject({ pdf: false, core: false, eng: false, cachedBytes: 0 })
          expect(
            await body(routeFetch(subresource('/ocr/pdf-11111111/pdf.worker.min.mjs'), a.ctx)),
          ).toBe(PDF_WORKER_BODY)
        }
        return original(request)
      },
    }
    const done = await downloadOcrAssets(
      {
        type: DOWNLOAD_OCR_ASSETS,
        buildId: BUILD_A,
        nonce: 'staged',
        packs: ['pdf', 'core', 'eng'],
        simd: true,
      },
      ctx,
      idleGuard,
      ocrManifest,
      () => {},
    )
    expect(done).toMatchObject({
      ok: false,
      reason: 'storage-full',
      status: { core: false, eng: false },
    })
    expect((await cache.keys()).map((entry) => entry.url)).toEqual([
      url('/ocr/pdf-11111111/pdf.worker.min.mjs'),
    ])
  })

  it('does not treat failed inventory reads as missing or delete a shared core', async () => {
    const a = await ocrHarness()
    const caches = a.storage.asCacheStorage()
    const request = {
      type: DOWNLOAD_OCR_ASSETS,
      buildId: BUILD_A,
      nonce: 'both',
      packs: ['core', 'eng', 'spa'],
      simd: true,
    } as const
    expect((await downloadOcrAssets(request, a.ctx, idleGuard, ocrManifest, () => {})).ok).toBe(
      true,
    )
    vi.spyOn(caches, 'keys').mockRejectedValueOnce(new Error('blocked'))
    await expect(
      ocrAssetsStatusReply('probe', true, caches, a.ctx.origin, ocrManifest),
    ).rejects.toThrow('blocked')
    vi.spyOn(caches, 'match').mockRejectedValueOnce(new Error('unavailable'))
    await expect(
      removeOcrAssets(
        { type: REMOVE_OCR_ASSETS, buildId: BUILD_A, nonce: 'remove', packs: ['spa'], simd: true },
        caches,
        a.ctx.origin,
        ocrManifest,
      ),
    ).rejects.toThrow('unavailable')
    expect(await ocrAssetsSnapshot(true, caches, a.ctx.origin, ocrManifest)).toMatchObject({
      core: true,
      eng: true,
      spa: false,
    })
  })

  it('probes the initiating window between assets when Web Locks fail', async () => {
    const a = await ocrHarness()
    const request = {
      type: DOWNLOAD_OCR_ASSETS,
      buildId: BUILD_A,
      nonce: 'stage',
      packs: ['core', 'eng'],
      simd: true,
    } as const
    await downloadOcrAssets(request, a.ctx, idleGuard, ocrManifest, () => {})
    a.server.requests.length = 0
    let performing = false
    const result = await downloadOcrAssets(
      { ...request, packs: ['pdf', 'spa'] },
      a.ctx,
      {
        ...idleGuard,
        queryLocks: () => Promise.reject(new Error('disabled')),
        matchWindows: () =>
          Promise.resolve([
            {
              id: 'initiator',
              url: a.ctx.origin,
              postMessage(message: unknown, transfer?: Transferable[]) {
                const port = transfer?.[0]
                if (
                  port instanceof MessagePort &&
                  typeof message === 'object' &&
                  message &&
                  'nonce' in message
                ) {
                  port.postMessage(performingStatusMessage(String(message.nonce), performing))
                  port.close()
                }
              },
            },
          ]),
      },
      ocrManifest,
      ({ completed }) => {
        performing = completed > 0
      },
    )
    expect(result).toMatchObject({
      ok: false,
      reason: 'performing',
      status: { core: true, eng: true, spa: false, pdf: false },
    })
    expect(a.server.requests).toHaveLength(1)
  })

  it('prunes stale hashed /ocr/** URLs on upgrade while preserving unchanged traineddata', async () => {
    const a = await ocrHarness()
    const caches = a.storage.asCacheStorage()
    await downloadOcrAssets(
      {
        type: DOWNLOAD_OCR_ASSETS,
        buildId: BUILD_A,
        nonce: 'dl-up',
        packs: ['pdf', 'core', 'eng'],
        simd: true,
      },
      a.ctx,
      idleGuard,
      ocrManifest,
      () => {},
    )

    // Simulate a new build where core hash changed but lang hash stayed identical.
    const nextManifest: OcrAssetManifestGlobal = {
      ...ocrManifest,
      coreDir: '/ocr/core-99999999',
      assets: ocrManifest.assets.map((entry) =>
        entry.pack === 'core'
          ? {
              ...entry,
              url: entry.url.replace('core-22222222', 'core-99999999'),
              file: entry.file.replace('core-22222222', 'core-99999999'),
            }
          : entry,
      ),
    }

    await pruneOcrCache(caches, a.ctx.origin, nextManifest)
    const snap = await ocrAssetsSnapshot(true, caches, a.ctx.origin, nextManifest)
    expect(snap).toMatchObject({ pdf: true, core: false, eng: true, spa: false })
  })
})
