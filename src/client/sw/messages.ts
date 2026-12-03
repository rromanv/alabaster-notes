import {
  PRECACHE_STATUS,
  REPAIR_PRECACHE,
  parseWorkerRequest,
  type PrecacheStatusMessage,
  type WorkerRequest,
} from '@/pwa/protocol'

import type { WorkerContext } from './context'
import { publishedCacheName } from './install'
import { cachedOrRepaired, lookup } from './routing'

/**
 * Messages (PLAN.md §7.3): accepted only from same-origin window clients, parsed as
 * a discriminated union, answered only on the supplied MessagePort.
 */
export interface IncomingMessage {
  readonly origin: string
  readonly source: unknown
  readonly data: unknown
  readonly ports: readonly MessagePort[]
}

export interface AcceptedMessage {
  readonly request: WorkerRequest
  readonly port: MessagePort
}

export function acceptMessage(
  event: IncomingMessage,
  origin: string,
  isWindowClient: (source: unknown) => boolean,
): AcceptedMessage | null {
  if (event.origin !== origin || !isWindowClient(event.source)) return null
  const request = parseWorkerRequest(event.data)
  const port = event.ports[0]
  if (request === null || port === undefined) return null
  return { request, port }
}

/**
 * Counts manifest entries absent from the published cache or stored with a non-200
 * status. A held Cache object keeps answering after its name is deleted, so a scan
 * that found everything re-resolves the published cache before saying so (PR
 * Council Round 2), and it must be the same attempt, by name (Round 3). If another
 * attempt is published now, that one is scanned once more; if it changes again, or
 * none is left, every entry counts as missing.
 */
export async function precacheStatus(
  nonce: string,
  ctx: WorkerContext,
): Promise<PrecacheStatusMessage> {
  const entries = ctx.index.entries()
  const reply = (missing: number): PrecacheStatusMessage => ({
    type: PRECACHE_STATUS,
    nonce,
    buildId: ctx.buildId,
    total: entries.length,
    missing,
  })
  let cache = await ctx.activeCache()
  for (let scans = 0; scans < 2 && cache !== null; scans++) {
    let missing = 0
    for (const [, cacheKey] of entries) {
      if ((await lookup(cache, cacheKey))?.status !== 200) missing += 1
    }
    if (missing > 0) return reply(missing)
    const scanned = publishedCacheName(cache)
    const now = await ctx.activeCache()
    if (now !== null && scanned !== undefined && publishedCacheName(now) === scanned) {
      return reply(0)
    }
    cache = now
  }
  return reply(entries.length)
}

/**
 * Try Again on an incomplete app line. With a published cache, each missing entry is
 * re-fetched through the same integrity-checked repair the fetch handler uses; only
 * verified bytes are stored. With no published cache left (the whole cache, or its
 * completion marker, was removed), a complete fresh attempt is staged instead.
 * Concurrent requests (several windows) share one run.
 */
const repairs = new WeakMap<WorkerContext, Promise<void>>()

export function repairPrecache(ctx: WorkerContext): Promise<void> {
  const running = repairs.get(ctx)
  if (running !== undefined) return running
  const run = runRepair(ctx).finally(() => repairs.delete(ctx))
  repairs.set(ctx, run)
  return run
}

async function runRepair(ctx: WorkerContext): Promise<void> {
  if ((await ctx.activeCache()) === null) {
    try {
      await ctx.reinstall()
    } catch {
      // Nothing was published; the status reply still reports what is missing.
    }
    return
  }
  for (const [url, cacheKey] of ctx.index.entries()) {
    await cachedOrRepaired(url, cacheKey, ctx)
  }
}

export async function respond(
  request: WorkerRequest,
  ctx: WorkerContext,
): Promise<PrecacheStatusMessage> {
  if (request.type === REPAIR_PRECACHE) await repairPrecache(ctx)
  return precacheStatus(request.nonce, ctx)
}
