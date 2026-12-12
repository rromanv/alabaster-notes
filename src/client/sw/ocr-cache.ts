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

async function matchOcrCache(caches: CacheStorage, fullUrl: string): Promise<Response | undefined> {
  try {
    return await caches.match(fullUrl, { cacheName: OCR_CACHE_NAME, ignoreVary: true })
  } catch {
    return undefined
  }
}

async function hasCached(caches: CacheStorage, fullUrl: string): Promise<boolean> {
  const hit = await matchOcrCache(caches, fullUrl)
  return hit?.status === 200
}

/**
 * Serves opt-in `/ocr/**` assets from `alabaster-ocr-v1` offline, or verifies them from network.
 * Only the `pdf` pack may cache on first verified use; `core`, `eng`, and `spa` are strictly
 * read-from-cache-or-verified-passthrough here (`DOWNLOAD_OCR_ASSETS` is their sole writer).
 */
export async function handleOcrFetch(
  url: string,
  asset: OcrAssetManifestEntry,
  ctx: WorkerContext,
): Promise<Response> {
  if (ctx.caches !== undefined) {
    const hit = await matchOcrCache(ctx.caches, url)
    if (hit?.status === 200) return hit
  }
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
  if (asset.pack === 'pdf' && ctx.caches !== undefined) {
    try {
      const cache = await ctx.caches.open(OCR_CACHE_NAME)
      await cache.put(url, response.clone())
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
  const exists = await caches
    .keys()
    .then((keys) => keys.includes(OCR_CACHE_NAME))
    .catch(() => false)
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
  const snapshot = await ocrAssetsSnapshot(simd, caches, origin, manifest)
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
 * streams progress updates, refuses downloads while performing (PERF-08), and rolls back newly
 * written entries atomically on any failure so partial packs never appear cached.
 */
export async function downloadOcrAssets(
  request: DownloadOcrAssetsRequest,
  sourceId: string | null,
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

  if (await anyWindowPerforming(ctx.origin, sourceId, updateGuard)) {
    const status = await ocrAssetsSnapshot(request.simd, caches, ctx.origin, manifest)
    return {
      type: OCR_DOWNLOAD_DONE,
      nonce: request.nonce,
      ok: false,
      reason: 'performing',
      status,
    }
  }

  const uniqueEntries = new Map<string, OcrAssetManifestEntry>()
  for (const pack of request.packs) {
    for (const entry of assetsForPack(pack, request.simd, manifest)) {
      uniqueEntries.set(entry.url, entry)
    }
  }
  const entries = [...uniqueEntries.values()]
  const missing: OcrAssetManifestEntry[] = []
  for (const entry of entries) {
    const fullUrl = new URL(entry.url, ctx.origin).href
    if (!(await hasCached(caches, fullUrl))) missing.push(entry)
  }

  const bytesTotal = sumBytes(missing)
  const total = missing.length
  if (total === 0) {
    const status = await ocrAssetsSnapshot(request.simd, caches, ctx.origin, manifest)
    return { type: OCR_DOWNLOAD_DONE, nonce: request.nonce, ok: true, status }
  }

  onProgress({
    type: OCR_DOWNLOAD_PROGRESS,
    nonce: request.nonce,
    completed: 0,
    total,
    bytesLoaded: 0,
    bytesTotal,
  })

  const writtenUrls: string[] = []
  let cache: Cache | null = null
  let failReason: OcrDownloadErrorReason | null = null
  let completed = 0
  let bytesLoaded = 0

  try {
    cache = await caches.open(OCR_CACHE_NAME)
    for (const entry of missing) {
      const fullUrl = new URL(entry.url, ctx.origin).href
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
        failReason = isNavigatorOffline() ? 'offline' : 'failed'
        break
      }
      const verdict = checkPrecacheResponse(fullUrl, response, ctx.origin)
      if (!verdict.ok) {
        failReason = classifyRejectedResponse(response)
        break
      }
      try {
        const bytes = await response.clone().arrayBuffer()
        const actualIntegrity = await sha384Integrity(bytes)
        if (actualIntegrity !== entry.integrity) {
          failReason = 'failed'
          break
        }
      } catch {
        failReason = 'failed'
        break
      }
      try {
        await cache.put(fullUrl, response)
      } catch (error: unknown) {
        failReason = isQuotaError(error) ? 'storage-full' : 'failed'
        break
      }
      writtenUrls.push(fullUrl)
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
  } catch (error: unknown) {
    failReason = isQuotaError(error) ? 'storage-full' : 'failed'
  }

  if (failReason !== null) {
    if (cache !== null) {
      for (const writtenUrl of writtenUrls) {
        await cache.delete(writtenUrl).catch(() => false)
      }
      const remaining = await cache.keys().catch(() => [])
      if (remaining.length === 0) await caches.delete(OCR_CACHE_NAME).catch(() => false)
    }
    const status = await ocrAssetsSnapshot(request.simd, caches, ctx.origin, manifest)
    return {
      type: OCR_DOWNLOAD_DONE,
      nonce: request.nonce,
      ok: false,
      reason: failReason,
      status,
    }
  }

  const status = await ocrAssetsSnapshot(request.simd, caches, ctx.origin, manifest)
  return { type: OCR_DOWNLOAD_DONE, nonce: request.nonce, ok: true, status }
}

/** Removes requested opt-in packs; drops `core` automatically once no language pack remains. */
export async function removeOcrAssets(
  request: RemoveOcrAssetsRequest,
  caches: CacheStorage,
  origin: string,
  manifest: OcrAssetManifestGlobal,
): Promise<OcrAssetsStatusReply> {
  const exists = await caches
    .keys()
    .then((keys) => keys.includes(OCR_CACHE_NAME))
    .catch(() => false)
  if (!exists) {
    return ocrAssetsStatusReply(request.nonce, request.simd, caches, origin, manifest)
  }

  const cache = await caches.open(OCR_CACHE_NAME)
  const packs = new Set<OcrPackId>(request.packs)
  for (const entry of manifest.assets) {
    if (!packs.has(entry.pack)) continue
    await cache.delete(new URL(entry.url, origin).href).catch(() => false)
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

  const remaining = await cache.keys().catch(() => [])
  if (remaining.length === 0) await caches.delete(OCR_CACHE_NAME).catch(() => false)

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
  const exists = await caches
    .keys()
    .then((keys) => keys.includes(OCR_CACHE_NAME))
    .catch(() => false)
  if (!exists) return
  const validUrls = new Set(manifest.assets.map((entry) => new URL(entry.url, origin).href))
  const cache = await caches.open(OCR_CACHE_NAME)
  const requests = await cache.keys()
  for (const request of requests) {
    if (!validUrls.has(request.url)) await cache.delete(request)
  }
  if ((await cache.keys()).length === 0) await caches.delete(OCR_CACHE_NAME)
}
