import {
  OCR_ASSETS_STATUS_REPLY,
  OCR_DOWNLOAD_DONE,
  OCR_DOWNLOAD_PROGRESS,
  type DownloadOcrAssetsRequest,
  type OcrAssetsSnapshot,
  type OcrAssetsStatusReply,
  type OcrDownloadDoneMessage,
  type OcrDownloadErrorReason,
  type OcrDownloadProgressMessage,
  type OcrPackBytes,
  type OcrPackId,
  type RemoveOcrAssetsRequest,
} from '@/pwa/protocol'

import { OCR_CACHE_NAME } from './cache-names'
import type { WorkerContext } from './context'
import { anyWindowPerforming, type UpdateGuardDeps } from './messages'
import { checkPrecacheResponse } from './precache-guard'

/** Returns the manifest entry matching an exact same-origin pathname, if any. */
export function ocrAssetForPathname(
  pathname: string,
  manifest: OcrAssetManifestGlobal | undefined,
): OcrAssetManifestEntry | undefined {
  if (manifest === undefined) return undefined
  return manifest.assets.find((entry) => entry.url === pathname)
}

/** Resolves the manifest entries required for one canonical pack (`pdf`, `core`, `eng`, `spa`). */
export function assetsForPack(
  pack: OcrPackId,
  simd: boolean,
  manifest: OcrAssetManifestGlobal,
): OcrAssetManifestEntry[] {
  if (pack !== 'core') {
    return manifest.assets.filter((entry) => entry.pack === pack)
  }
  const wanted = simd ? 'simd' : 'fallback'
  return manifest.assets.filter(
    (entry) => entry.pack === 'core' && (entry.variant === 'common' || entry.variant === wanted),
  )
}

function sumBytes(entries: readonly OcrAssetManifestEntry[]): number {
  let total = 0
  for (const entry of entries) total += entry.bytes
  return total
}

export function packBytesOf(simd: boolean, manifest: OcrAssetManifestGlobal): OcrPackBytes {
  return {
    pdf: sumBytes(assetsForPack('pdf', simd, manifest)),
    core: sumBytes(assetsForPack('core', simd, manifest)),
    eng: sumBytes(assetsForPack('eng', simd, manifest)),
    spa: sumBytes(assetsForPack('spa', simd, manifest)),
  }
}

// Serialize short cache changes and inventories, not PDF fetches or performance probes.
let cacheIdle = Promise.resolve()
function withCache<T>(operation: () => Promise<T>): Promise<T> {
  const result = cacheIdle.then(operation)
  cacheIdle = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function matchOcrCache(caches: CacheStorage, fullUrl: string): Promise<Response | undefined> {
  return caches.match(fullUrl, { cacheName: OCR_CACHE_NAME, ignoreVary: true })
}

async function hasCached(caches: CacheStorage, fullUrl: string): Promise<boolean> {
  const hit = await matchOcrCache(caches, fullUrl)
  return hit?.status === 200
}

/**
 * Only PDF extraction may fetch on first use. Eviction after admission is not consent
 * to repair the engine or language data over the network.
 */
export async function handleOcrFetch(
  url: string,
  asset: OcrAssetManifestEntry,
  ctx: WorkerContext,
): Promise<Response> {
  if (ctx.caches !== undefined) {
    const hit = await matchOcrCache(ctx.caches, url).catch(() => undefined)
    if (hit?.status === 200) return hit
  }
  if (asset.pack !== 'pdf') return Response.error()
  let response: Response
  try {
    response = await ctx.fetch(
      new Request(url, {
        credentials: 'same-origin',
        integrity: asset.integrity,
        cache: 'no-store',
      }),
    )
  } catch {
    return Response.error()
  }
  if (!checkPrecacheResponse(url, response, ctx.origin).ok) {
    return Response.error()
  }
  const caches = ctx.caches
  if (caches !== undefined) {
    try {
      await withCache(async () => {
        const cache = await caches.open(OCR_CACHE_NAME)
        await cache.put(url, response.clone())
      })
    } catch {
      // Storage full: still serve the verified PDF worker/decoder bytes.
    }
  }
  return response
}

/** Computes pack readiness and cached byte totals without creating an empty cache. */
export async function ocrAssetsSnapshot(
  simd: boolean,
  caches: CacheStorage,
  origin: string,
  manifest: OcrAssetManifestGlobal,
): Promise<OcrAssetsSnapshot> {
  const packBytes = packBytesOf(simd, manifest)
  const exists = (await caches.keys()).includes(OCR_CACHE_NAME)
  if (!exists) {
    return { pdf: false, core: false, eng: false, spa: false, cachedBytes: 0, packBytes }
  }

  const cachedUrls = new Set<string>()
  let cachedBytes = 0
  for (const entry of manifest.assets) {
    const fullUrl = new URL(entry.url, origin).href
    if (await hasCached(caches, fullUrl)) {
      cachedUrls.add(entry.url)
      cachedBytes += entry.bytes
    }
  }

  const packReady = (pack: OcrPackId): boolean => {
    const needed = assetsForPack(pack, simd, manifest)
    return needed.length > 0 && needed.every((entry) => cachedUrls.has(entry.url))
  }

  return {
    pdf: packReady('pdf'),
    core: packReady('core'),
    eng: packReady('eng'),
    spa: packReady('spa'),
    cachedBytes,
    packBytes,
  }
}

export async function ocrAssetsStatusReply(
  nonce: string,
  simd: boolean,
  caches: CacheStorage,
  origin: string,
  manifest: OcrAssetManifestGlobal,
): Promise<OcrAssetsStatusReply> {
  const snapshot = await withCache(() => ocrAssetsSnapshot(simd, caches, origin, manifest))
  return { type: OCR_ASSETS_STATUS_REPLY, nonce, ...snapshot }
}

function classifyRejectedResponse(response: Response): OcrDownloadErrorReason {
  const mediaType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  if (
    response.redirected ||
    response.status === 401 ||
    response.status === 403 ||
    mediaType === 'text/html'
  ) {
    return 'auth'
  }
  return 'failed'
}

function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const name = 'name' in error ? String((error as { name?: unknown }).name) : ''
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
}

function isNavigatorOffline(): boolean {
  return (
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' && !navigator.onLine
  )
}

async function sha384Integrity(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-384', bytes)
  let binary = ''
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte)
  return `sha384-${btoa(binary)}`
}

/**
 * Explicit opt-in pack download: verifies every asset by SHA-384 and `checkPrecacheResponse`,
 * Stage verified responses outside the cache. Readers keep using completed packs
 * while a transfer is in flight, even after the initiating page leaves.
 */
export async function downloadOcrAssets(
  request: DownloadOcrAssetsRequest,
  ctx: WorkerContext,
  updateGuard: UpdateGuardDeps,
  manifest: OcrAssetManifestGlobal,
  onProgress: (message: OcrDownloadProgressMessage) => void,
): Promise<OcrDownloadDoneMessage> {
  const caches = ctx.caches
  if (caches === undefined) {
    return {
      type: OCR_DOWNLOAD_DONE,
      nonce: request.nonce,
      ok: false,
      reason: 'failed',
      status: {
        pdf: false,
        core: false,
        eng: false,
        spa: false,
        cachedBytes: 0,
        packBytes: packBytesOf(request.simd, manifest),
      },
    }
  }

  const finish = async (reason?: OcrDownloadErrorReason): Promise<OcrDownloadDoneMessage> => {
    const status = await withCache(() =>
      ocrAssetsSnapshot(request.simd, caches, ctx.origin, manifest),
    )
    return {
      type: OCR_DOWNLOAD_DONE,
      nonce: request.nonce,
      ok: !reason,
      status,
      ...(reason ? { reason } : {}),
    }
  }
  if (await anyWindowPerforming(ctx.origin, null, updateGuard)) return finish('performing')

  const uniqueEntries = new Map<string, OcrAssetManifestEntry>()
  for (const pack of request.packs) {
    for (const entry of assetsForPack(pack, request.simd, manifest)) {
      uniqueEntries.set(entry.url, entry)
    }
  }
  const missing = await withCache(async () => {
    const entries: OcrAssetManifestEntry[] = []
    for (const entry of uniqueEntries.values()) {
      if (!(await hasCached(caches, new URL(entry.url, ctx.origin).href))) entries.push(entry)
    }
    return entries
  })

  const bytesTotal = sumBytes(missing)
  const total = missing.length
  if (total === 0) return finish()
  if (isNavigatorOffline()) return finish('offline')

  onProgress({
    type: OCR_DOWNLOAD_PROGRESS,
    nonce: request.nonce,
    completed: 0,
    total,
    bytesLoaded: 0,
    bytesTotal,
  })

  const staged = new Map<string, Response>()
  let completed = 0
  let bytesLoaded = 0

  try {
    for (const entry of missing) {
      const fullUrl = new URL(entry.url, ctx.origin).href
      if (await anyWindowPerforming(ctx.origin, null, updateGuard))
        return await finish('performing')
      let response: Response
      try {
        // Fetch without Request.integrity so checkPrecacheResponse classifies Access redirects and
        // HTML responses as 'auth' cleanly before we verify SHA-384 via Web Crypto below.
        response = await ctx.fetch(
          new Request(fullUrl, {
            credentials: 'same-origin',
            cache: 'no-store',
          }),
        )
      } catch {
        return await finish(isNavigatorOffline() ? 'offline' : 'failed')
      }
      const verdict = checkPrecacheResponse(fullUrl, response, ctx.origin)
      if (!verdict.ok) {
        return await finish(classifyRejectedResponse(response))
      }
      const bytes = await response.clone().arrayBuffer()
      if ((await sha384Integrity(bytes)) !== entry.integrity) return await finish('failed')
      staged.set(fullUrl, response)
      completed += 1
      bytesLoaded += entry.bytes
      onProgress({
        type: OCR_DOWNLOAD_PROGRESS,
        nonce: request.nonce,
        completed,
        total,
        bytesLoaded,
        bytesTotal,
      })
    }
    await withCache(async () => {
      const cache = await caches.open(OCR_CACHE_NAME)
      const inserted: string[] = []
      try {
        for (const [url, response] of staged) {
          // A PDF first-use or another completed transfer may now own this entry.
          if (await hasCached(caches, url)) continue
          await cache.put(url, response)
          inserted.push(url)
        }
      } catch (error) {
        for (const url of inserted) await cache.delete(url).catch(() => false)
        if ((await cache.keys()).length === 0) await caches.delete(OCR_CACHE_NAME)
        throw error
      }
    })
  } catch (error: unknown) {
    return finish(isQuotaError(error) ? 'storage-full' : 'failed')
  }
  return finish()
}

/** Removes requested opt-in packs; drops `core` automatically once no language pack remains. */
export async function removeOcrAssets(
  request: RemoveOcrAssetsRequest,
  caches: CacheStorage,
  origin: string,
  manifest: OcrAssetManifestGlobal,
): Promise<OcrAssetsStatusReply> {
  await withCache(async () => {
    if (!(await caches.keys()).includes(OCR_CACHE_NAME)) return
    const cache = await caches.open(OCR_CACHE_NAME)
    const packs = new Set<OcrPackId>(request.packs)
    for (const entry of manifest.assets) {
      if (!packs.has(entry.pack)) continue
      await cache.delete(new URL(entry.url, origin).href)
    }

    const anyLangLeft = await Promise.all(
      manifest.assets
        .filter((entry) => entry.pack === 'eng' || entry.pack === 'spa')
        .map((entry) => hasCached(caches, new URL(entry.url, origin).href)),
    ).then((flags) => flags.some(Boolean))

    if (!anyLangLeft) {
      for (const entry of manifest.assets) {
        if (entry.pack === 'core') {
          await cache.delete(new URL(entry.url, origin).href).catch(() => false)
        }
      }
    }

    if ((await cache.keys()).length === 0) await caches.delete(OCR_CACHE_NAME)
  })
  return ocrAssetsStatusReply(request.nonce, request.simd, caches, origin, manifest)
}

/**
 * Deletes stale `/ocr/**` entries whose content-hashed URLs are no longer in this build's manifest,
 * keeping unchanged traineddata across app releases without re-hashing cached files (AM9).
 */
export async function pruneOcrCache(
  caches: CacheStorage,
  origin: string,
  manifest: OcrAssetManifestGlobal,
): Promise<void> {
  await withCache(async () => {
    if (!(await caches.keys()).includes(OCR_CACHE_NAME)) return
    const validUrls = new Set(manifest.assets.map((entry) => new URL(entry.url, origin).href))
    const cache = await caches.open(OCR_CACHE_NAME)
    const requests = await cache.keys()
    for (const request of requests) {
      if (!validUrls.has(request.url)) await cache.delete(request)
    }
    if ((await cache.keys()).length === 0) await caches.delete(OCR_CACHE_NAME)
  })
}
