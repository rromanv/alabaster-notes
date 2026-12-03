import {
  COMPLETE_MARKER_PATH,
  attemptId,
  parseShellCacheName,
  shellCacheName,
  type ShellCacheName,
} from './cache-names'
import type { PrecacheIndex } from './context'
import { checkPrecacheResponse } from './precache-guard'

/**
 * Install and activate for per-attempt staging caches (PLAN.md §7.3, §17 A2).
 * Workbox's own install/activate lifecycle never runs.
 */
export class PrecacheRejected extends Error {
  override readonly name = 'PrecacheRejected'
}

export interface InstallOptions {
  readonly buildId: string
  readonly origin: string
  readonly index: PrecacheIndex
  readonly caches: CacheStorage
  readonly fetch: (request: Request) => Promise<Response>
  readonly now: () => number
  readonly randomHex: () => string
}

function markerUrl(origin: string): string {
  return new URL(COMPLETE_MARKER_PATH, origin).href
}

async function isComplete(caches: CacheStorage, name: string, origin: string): Promise<boolean> {
  const cache = await caches.open(name)
  return (await cache.match(markerUrl(origin))) !== undefined
}

async function shellCaches(caches: CacheStorage): Promise<ShellCacheName[]> {
  return (await caches.keys())
    .map(parseShellCacheName)
    .filter((entry): entry is ShellCacheName => entry !== null)
}

function newestFirst(a: ShellCacheName, b: ShellCacheName): number {
  if (a.attemptId === b.attemptId) return 0
  return a.attemptId < b.attemptId ? 1 : -1
}

/** The newest complete attempt for a build, or null when none is complete. */
export async function findPublishedCache(
  caches: CacheStorage,
  buildId: string,
  origin: string,
): Promise<string | null> {
  const own = (await shellCaches(caches)).filter((entry) => entry.buildId === buildId)
  for (const entry of own.sort(newestFirst)) {
    if (await isComplete(caches, entry.name, origin)) return entry.name
  }
  return null
}

/**
 * Fetches every manifest entry with its integrity into a fresh staging cache, then
 * writes the completion marker. On any failure only this attempt's cache is deleted;
 * a published cache is never mutated or deleted here.
 */
export async function installBuild(options: InstallOptions): Promise<string> {
  const { buildId, origin, index, caches } = options

  // A stale incomplete attempt of this build (for example, a crashed install) goes first.
  for (const entry of await shellCaches(caches)) {
    if (entry.buildId === buildId && !(await isComplete(caches, entry.name, origin))) {
      await caches.delete(entry.name)
    }
  }

  const attempt = attemptId(options.now(), options.randomHex())
  const name = shellCacheName(buildId, attempt)
  const cache = await caches.open(name)
  try {
    for (const [url, cacheKey] of index.entries()) {
      const integrity = index.integrityFor(cacheKey)
      if (integrity === undefined) throw new PrecacheRejected(`${url}: no integrity`)
      const response = await options.fetch(
        new Request(url, {
          credentials: 'same-origin',
          integrity,
          // Revisioned entries bypass the HTTP cache; content-hashed assets may use it.
          cache: cacheKey === url ? 'default' : 'reload',
        }),
      )
      const verdict = checkPrecacheResponse(url, response, origin)
      if (!verdict.ok) throw new PrecacheRejected(`${url}: ${verdict.reason}`)
      await cache.put(cacheKey, response)
    }
    await cache.put(
      markerUrl(origin),
      new Response(JSON.stringify({ buildId, attempt }), {
        headers: { 'content-type': 'application/json' },
      }),
    )
    // A Cache object stays writable after its name is deleted, so writes alone prove
    // nothing: succeed only if this attempt is still published under its name.
    if ((await openPublished(caches, name, origin)) === null) {
      throw new PrecacheRejected(`${name} was removed during installation`)
    }
    return name
  } catch (error: unknown) {
    await caches.delete(name)
    throw error
  }
}

export interface ActivateOptions {
  readonly buildId: string
  readonly origin: string
  readonly caches: CacheStorage
}

/**
 * Publishes the newest complete attempt of this build, then deletes every shell cache
 * whose install attempt started before it, of any build: the previous build, earlier
 * attempts of this build, and abandoned attempts. Attempt IDs come from this device's
 * clock, and a registration installs one worker at a time, so a cache whose attempt
 * started later belongs to an install that began after this one (for example, a
 * newer deployment still installing) and is kept. BUILD_ID order is never used:
 * builds from the same second, or from a build machine with a skewed clock, would
 * mis-order (PR Council Round 1). Nothing is deleted without a published cache.
 */
export async function activateBuild(options: ActivateOptions): Promise<string | null> {
  const { buildId, origin, caches } = options
  const published = await findPublishedCache(caches, buildId, origin)
  if (published === null) return null
  const own = parseShellCacheName(published)
  if (own === null) return null
  for (const entry of await shellCaches(caches)) {
    if (entry.name !== published && entry.attemptId < own.attemptId) {
      await caches.delete(entry.name)
    }
  }
  return published
}

/**
 * Resolves (and remembers) this build's published cache for fetch and message
 * handlers. A CacheStorage error counts as "nothing published" and is never
 * remembered, so one failed lookup cannot poison later requests.
 */
export function createActiveCacheResolver(
  caches: CacheStorage,
  buildId: string,
  origin: string,
): () => Promise<Cache | null> {
  let pending: Promise<string | null> | null = null
  return async () => {
    try {
      pending ??= findPublishedCache(caches, buildId, origin)
      const name = await pending
      // Re-verified on every use: the cache or its completion marker may have been
      // removed while this worker stayed alive (PLAN.md §17 A2).
      const cache = name === null ? null : await openPublished(caches, name, origin)
      if (cache === null) pending = null
      return cache
    } catch {
      pending = null
      return null
    }
  }
}

/** Opens a cache only if it still exists and still carries its completion marker. */
async function openPublished(
  caches: CacheStorage,
  name: string,
  origin: string,
): Promise<Cache | null> {
  // `has` first: `open` would otherwise recreate a deleted cache as an empty one.
  if (!(await caches.has(name))) return null
  const cache = await caches.open(name)
  return (await cache.match(markerUrl(origin))) === undefined ? null : cache
}
