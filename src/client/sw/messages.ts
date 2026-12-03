import {
  PRECACHE_STATUS,
  REPAIR_PRECACHE,
  parseWorkerRequest,
  type PrecacheStatusMessage,
  type WorkerRequest,
} from '@/pwa/protocol'

import type { WorkerContext } from './context'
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

/** Counts manifest entries absent from the published cache or stored with a non-200 status. */
export async function precacheStatus(
  nonce: string,
  ctx: WorkerContext,
): Promise<PrecacheStatusMessage> {
  const entries = ctx.index.entries()
  const cache = await ctx.activeCache()
  let missing = 0
  for (const [, cacheKey] of entries) {
    const response = cache === null ? undefined : await lookup(cache, cacheKey)
    if (response?.status !== 200) missing += 1
  }
  return { type: PRECACHE_STATUS, nonce, buildId: ctx.buildId, total: entries.length, missing }
}

/**
 * Re-fetches each missing entry through the same integrity-checked repair the fetch
 * handler uses; only verified bytes are stored. Entries that still fail stay missing.
 */
export async function repairPrecache(ctx: WorkerContext): Promise<void> {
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
