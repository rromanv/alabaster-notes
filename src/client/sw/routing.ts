import type { WorkerContext } from './context'
import { handleOcrFetch, ocrAssetForPathname } from './ocr-cache'
import { checkPrecacheResponse } from './precache-guard'
import { isReservedPath } from './reserved'

/**
 * Fetch handling (PLAN.md §7.3, §17 A3). One canonical lookup,
 * `cache.match(cacheKey, { ignoreVary: true })` against the published cache, serves
 * every request; `CHECK_PRECACHE` counts with the same lookup. A CacheStorage error
 * is a miss, never a failed request, so navigations still reach the network.
 */
export async function lookup(cache: Cache, cacheKey: string): Promise<Response | undefined> {
  try {
    return await cache.match(cacheKey, { ignoreVary: true })
  } catch {
    return undefined
  }
}

/** A same-origin fetch that must pass both the integrity check and the guard. */
export async function verifiedFetch(
  url: string,
  cacheKey: string,
  ctx: WorkerContext,
): Promise<Response | null> {
  const integrity = ctx.index.integrityFor(cacheKey)
  if (integrity === undefined) return null
  try {
    const response = await ctx.fetch(
      new Request(url, { credentials: 'same-origin', integrity, cache: 'no-store' }),
    )
    return checkPrecacheResponse(url, response, ctx.origin).ok ? response : null
  } catch {
    // Integrity mismatch, offline, or a redirect the browser refused.
    return null
  }
}

/** Serves from the published cache; on a miss, repairs it with a verified fetch. */
export async function cachedOrRepaired(
  url: string,
  cacheKey: string,
  ctx: WorkerContext,
): Promise<Response | null> {
  const cache = await ctx.activeCache()
  const hit = cache === null ? undefined : await lookup(cache, cacheKey)
  // Only a stored 200 counts, exactly as CHECK_PRECACHE counts it.
  if (hit?.status === 200) return hit
  const fresh = await verifiedFetch(url, cacheKey, ctx)
  if (fresh === null) return null
  if (cache !== null) {
    try {
      await cache.put(cacheKey, fresh.clone())
    } catch {
      // Storage is full: still serve the verified response.
    }
  }
  return fresh
}

/**
 * Navigations: the cached `/`, then an integrity-checked repair, then the unchanged
 * network response, which is never cached (it may be an Access sign-in redirect or
 * a newer deployment's page).
 */
export async function handleNavigation(request: Request, ctx: WorkerContext): Promise<Response> {
  const rootUrl = new URL('/', ctx.origin).href
  const cacheKey = ctx.index.cacheKeyFor(rootUrl)
  if (cacheKey !== undefined) {
    const shell = await cachedOrRepaired(rootUrl, cacheKey, ctx)
    if (shell !== null) return shell
  }
  return ctx.fetch(request)
}

/** Manifest assets: cached or verified, otherwise a network error, never unverified bytes. */
export async function handleAsset(
  url: string,
  cacheKey: string,
  ctx: WorkerContext,
): Promise<Response> {
  return (await cachedOrRepaired(url, cacheKey, ctx)) ?? Response.error()
}

/**
 * Navigation is matched first, so `/` and every deep link share one handler.
 * Reserved paths, other origins, non-GET requests and URLs outside the manifest are
 * left to the network.
 */
export function routeFetch(request: Request, ctx: WorkerContext): Promise<Response> | undefined {
  if (request.method !== 'GET') return undefined
  const url = new URL(request.url)
  if (url.origin !== ctx.origin || isReservedPath(url.pathname)) return undefined
  if (request.mode === 'navigate') return handleNavigation(request, ctx)
  const cacheKey = ctx.index.cacheKeyFor(url.href)
  if (cacheKey !== undefined) return handleAsset(url.href, cacheKey, ctx)
  const ocrAsset = ocrAssetForPathname(url.pathname, ctx.ocrManifest)
  if (ocrAsset !== undefined) return handleOcrFetch(url.href, ocrAsset, ctx)
  // Old tabs can still reference a previous build's reader. Never repair it on demand.
  if (/^\/ocr\/(?:core|lang)-/.test(url.pathname)) return Promise.resolve(Response.error())
  return undefined
}
