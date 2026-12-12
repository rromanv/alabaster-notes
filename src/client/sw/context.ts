/** What the fetch, message and install handlers need from the worker (PLAN.md §7.3). */
export interface PrecacheIndex {
  /** `[url, cacheKey]` for every manifest entry. */
  entries(): readonly (readonly [string, string])[]
  /** Exact lookup: the URL must be a manifest URL. */
  cacheKeyFor(url: string): string | undefined
  integrityFor(cacheKey: string): string | undefined
}

export interface WorkerContext {
  readonly origin: string
  readonly buildId: string
  readonly index: PrecacheIndex
  readonly fetch: (request: Request) => Promise<Response>
  /** This build's published cache: its newest complete attempt. */
  readonly activeCache: () => Promise<Cache | null>
  /**
   * Stages a complete fresh attempt for this build (the install step), for when no
   * published cache exists anymore. A failure leaves every existing cache untouched.
   */
  readonly reinstall: () => Promise<void>
  /** CacheStorage handle used by opt-in `/ocr/**` routes and messages (G1). */
  readonly caches?: CacheStorage
  /** Build-injected same-origin `/ocr/**` asset manifest (G1). */
  readonly ocrManifest?: OcrAssetManifestGlobal
}

/** Workbox's PrecacheController, used for bookkeeping only (PLAN.md §17 A3). */
export interface PrecacheBookkeeping {
  getURLsToCacheKeys(): Map<string, string>
  getCacheKeyForURL(url: string): string | undefined
  getIntegrityForCacheKey(cacheKey: string): string | undefined
}

export function precacheIndexFrom(controller: PrecacheBookkeeping): PrecacheIndex {
  return {
    entries: () => [...controller.getURLsToCacheKeys()],
    cacheKeyFor: (url) => controller.getCacheKeyForURL(url),
    integrityFor: (cacheKey) => controller.getIntegrityForCacheKey(cacheKey),
  }
}
