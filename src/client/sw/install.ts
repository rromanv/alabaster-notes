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

/**
 * Why an attempt was staged, recorded in its completion marker. `install` is the
 * registration's install step (one at a time, in the browser's job queue); `repair`
 * is a Try Again reinstall by the active worker, which runs outside that queue.
 */
export type AttemptReason = 'install' | 'repair'

export interface InstallOptions {
  readonly buildId: string
  readonly origin: string
  readonly index: PrecacheIndex
  readonly caches: CacheStorage
  readonly fetch: (request: Request) => Promise<Response>
  readonly now: () => number
  readonly randomHex: () => string
  /** Defaults to `install`. */
  readonly reason?: AttemptReason
}

function markerUrl(origin: string): string {
  return new URL(COMPLETE_MARKER_PATH, origin).href
}

/**
 * Reads an attempt's completion marker without opening its cache: a named
 * `CacheStorage.match` never creates a cache, so a cache deleted at any moment is
 * never recreated empty (PR Council Round 3). Null when the cache or marker is gone.
 * A marker without a reason (written before Round 4) counts as an install.
 */
async function readMarker(
  caches: CacheStorage,
  name: string,
  origin: string,
): Promise<{ readonly reason: AttemptReason } | null> {
  const marker = await caches.match(markerUrl(origin), { cacheName: name })
  if (marker === undefined) return null
  try {
    const body = (await marker.json()) as { reason?: unknown }
    return { reason: body.reason === 'repair' ? 'repair' : 'install' }
  } catch {
    return { reason: 'install' }
  }
}

async function isComplete(caches: CacheStorage, name: string, origin: string): Promise<boolean> {
  return (await readMarker(caches, name, origin)) !== null
}

/**
 * Shell caches in creation order. `CacheStorage.keys()` returns names in the order
 * their caches were created, which is this device's install-attempt order whatever
 * its clock says (PR Council Round 2): the attempt ID only makes names unique.
 */
async function shellCaches(caches: CacheStorage): Promise<ShellCacheName[]> {
  return (await caches.keys())
    .map(parseShellCacheName)
    .filter((entry): entry is ShellCacheName => entry !== null)
}

/** The newest complete attempt for a build, or null when none is complete. */
export async function findPublishedCache(
  caches: CacheStorage,
  buildId: string,
  origin: string,
): Promise<string | null> {
  const own = (await shellCaches(caches)).filter((entry) => entry.buildId === buildId)
  for (const entry of own.reverse()) {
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
      new Response(JSON.stringify({ buildId, attempt, reason: options.reason ?? 'install' }), {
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
 * Publishes the newest complete attempt of this build, then deletes the shell caches
 * created before this build's newest complete *install* attempt, of any build: the
 * previous build, earlier attempts of this build, and abandoned attempts.
 *
 * - Order comes from one `CacheStorage.keys()` snapshot (creation order), never from
 *   BUILD_ID (same-second or skewed build clocks, PR Council Round 1) nor from this
 *   device's clock, which can move backwards (Round 2).
 * - The cutoff is an install attempt, never a `repair`: installs run one at a time
 *   in the registration's queue, so every cache created after this worker's install
 *   began later and is kept (for example, a newer deployment still installing). A
 *   repair runs outside that queue and can be created after such a cache, so it never
 *   moves the cutoff (PR Council Round 3). Its cache is kept as a spare copy.
 * - With no install attempt of this build left (it was evicted), nothing is deleted.
 *   Nothing is deleted without a published cache either.
 */
export async function activateBuild(options: ActivateOptions): Promise<string | null> {
  const { buildId, origin, caches } = options
  const published = await findPublishedCache(caches, buildId, origin)
  if (published === null) return null
  const snapshot = await shellCaches(caches)
  let cutoff = 0
  for (let position = snapshot.length - 1; position >= 0; position--) {
    const entry = snapshot[position]
    if (entry?.buildId !== buildId) continue
    if ((await readMarker(caches, entry.name, origin))?.reason === 'install') {
      cutoff = position
      break
    }
  }
  for (const entry of snapshot.slice(0, cutoff)) {
    await caches.delete(entry.name)
  }
  return published
}

/**
 * The activate step: clean up, then claim open windows. A CacheStorage error during
 * clean-up never stops the claim; the next activation cleans up instead (PLAN.md
 * §18 R7). Without the claim, a first-install page would stay on "Saving…".
 */
export function activateAndClaim(
  options: ActivateOptions,
  claim: () => Promise<void>,
): Promise<void> {
  return activateBuild(options)
    .catch(() => null)
    .then(() => claim())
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
      // A remembered cache that is no longer published is forgotten, and the
      // published cache is looked up afresh at once (PR Council Round 3).
      for (;;) {
        const fresh = pending === null
        pending ??= findPublishedCache(caches, buildId, origin)
        const name = await pending
        // Re-verified on every use: the cache or its completion marker may have been
        // removed while this worker stayed alive (PLAN.md §17 A2).
        const cache = name === null ? null : await openPublished(caches, name, origin)
        if (cache !== null) return cache
        pending = null
        if (fresh) return null
      }
    } catch {
      pending = null
      return null
    }
  }
}

/** The published cache name behind each Cache object the resolver handed out. */
const publishedNames = new WeakMap<Cache, string>()

/** The name a published Cache object was opened under, if the resolver opened it. */
export function publishedCacheName(cache: Cache): string | undefined {
  return publishedNames.get(cache)
}

/** Opens a cache only if it still exists and still carries its completion marker. */
async function openPublished(
  caches: CacheStorage,
  name: string,
  origin: string,
): Promise<Cache | null> {
  // The marker is checked without opening first: `open` would recreate a deleted cache.
  if ((await readMarker(caches, name, origin)) === null) return null
  const cache = await caches.open(name)
  // Deleted in between: `open` made an empty cache, which has no marker and is unused.
  if ((await cache.match(markerUrl(origin))) === undefined) return null
  publishedNames.set(cache, name)
  return cache
}
