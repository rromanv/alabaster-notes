import {
  PRECACHE_STATUS,
  REPAIR_PRECACHE,
  UPDATE_APPLIED,
  checkPerformingMessage,
  parsePerformingStatus,
  parseWorkerRequest,
  PERFORMING_LOCK,
  type ApplyUpdateMessage,
  type CheckPrecacheMessage,
  type PrecacheStatusMessage,
  type RepairPrecacheMessage,
  type UpdateAppliedMessage,
  type WorkerRequest,
} from '@/pwa/protocol'

import type { WorkerContext } from './context'
import { publishedCacheName } from './install'
import { cachedOrRepaired, lookup } from './routing'

/**
 * Messages (PLAN.md §7.3, C1 PLAN.md §5): accepted only from same-origin window clients, parsed
 * as a discriminated union, answered only on the supplied MessagePort.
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
  readonly sourceId: string | null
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
  const sourceId =
    typeof event.source === 'object' &&
    event.source !== null &&
    'id' in event.source &&
    typeof (event.source as { id?: unknown }).id === 'string'
      ? (event.source as { id: string }).id
      : null
  return { request, port, sourceId }
}

/**
 * Counts manifest entries absent from the published cache or stored with a non-200
 * status. A held Cache object keeps answering after its name is deleted, so a scan
 * that found everything re-resolves the published cache before saying so (PR
 * Council Round 2), and it must be the same attempt, by name (Round 3).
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

// Explicit Update Ready activation (C1 PLAN.md §5, AM1) ----------------------------------------

export interface LockSnapshotLike {
  readonly held?: readonly { readonly name?: string; readonly mode?: string }[]
  readonly pending?: readonly { readonly name?: string; readonly mode?: string }[]
}

export interface WindowClientLike {
  readonly id: string
  readonly url: string
  postMessage(message: unknown, transfer?: Transferable[]): void
}

export interface UpdateGuardDeps {
  readonly queryLocks?: (() => Promise<LockSnapshotLike>) | null
  readonly matchWindows?: () => Promise<readonly WindowClientLike[]>
  readonly activateWaiting: () => Promise<void>
  readonly createChannel?: () => MessageChannel
  readonly createNonce?: () => string
  readonly queryTimeoutMs?: number
}

const DEFAULT_PERFORM_QUERY_MS = 500

async function probeWindowPerforming(
  client: WindowClientLike,
  deps: UpdateGuardDeps,
): Promise<boolean> {
  const nonce = deps.createNonce?.() ?? crypto.randomUUID()
  const channel = deps.createChannel?.() ?? new MessageChannel()
  const timeoutMs = deps.queryTimeoutMs ?? DEFAULT_PERFORM_QUERY_MS
  const performing = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      // Fail safe: an unresponsive window counts as performing.
      resolve(true)
    }, timeoutMs)
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      clearTimeout(timer)
      const parsed = parsePerformingStatus(event.data, nonce)
      resolve(parsed === null ? true : parsed.performing)
    }
    try {
      client.postMessage(checkPerformingMessage(nonce), [channel.port2])
    } catch {
      clearTimeout(timer)
      resolve(true)
    }
  })
  channel.port1.onmessage = null
  channel.port1.close()
  return performing
}

/**
 * True when any window is currently performing (or when fallback probing cannot rule it out).
 * With Web Locks, checks BOTH `held` and `pending` entries with `mode === 'shared'` so the
 * initiating tab's own `exclusive` Refresh lock never self-blocks while a concurrent performer
 * waiting in `pending` still blocks activation.
 */
export async function anyWindowPerforming(
  origin: string,
  sourceId: string | null,
  deps: UpdateGuardDeps,
): Promise<boolean> {
  if (deps.queryLocks !== undefined && deps.queryLocks !== null) {
    try {
      const snapshot = await deps.queryLocks()
      const all = [...(snapshot.held ?? []), ...(snapshot.pending ?? [])]
      return all.some((lock) => lock.name === PERFORMING_LOCK && lock.mode === 'shared')
    } catch {
      // Fall through to window probing if lock query fails unexpectedly.
    }
  }
  if (deps.matchWindows === undefined) return false
  try {
    const windows = await deps.matchWindows()
    const others = windows.filter((client) => {
      if (sourceId !== null && client.id === sourceId) return false
      try {
        return new URL(client.url).origin === origin
      } catch {
        return false
      }
    })
    if (others.length === 0) return false
    const verdicts = await Promise.all(others.map((client) => probeWindowPerforming(client, deps)))
    return verdicts.some(Boolean)
  } catch {
    return true
  }
}

export async function handleApplyUpdate(
  request: ApplyUpdateMessage,
  sourceId: string | null,
  ctx: WorkerContext,
  deps: UpdateGuardDeps,
): Promise<{ readonly reply: UpdateAppliedMessage; readonly activate: boolean }> {
  if (request.buildId !== ctx.buildId) {
    return {
      reply: { type: UPDATE_APPLIED, nonce: request.nonce, ok: false, reason: 'mismatch' },
      activate: false,
    }
  }
  const status = await precacheStatus(request.nonce, ctx)
  if (status.total === 0 || status.missing > 0) {
    return {
      reply: { type: UPDATE_APPLIED, nonce: request.nonce, ok: false, reason: 'incomplete' },
      activate: false,
    }
  }
  if (await anyWindowPerforming(ctx.origin, sourceId, deps)) {
    return {
      reply: { type: UPDATE_APPLIED, nonce: request.nonce, ok: false, reason: 'performing' },
      activate: false,
    }
  }
  return {
    reply: { type: UPDATE_APPLIED, nonce: request.nonce, ok: true },
    activate: true,
  }
}

export async function respond(
  request: CheckPrecacheMessage | RepairPrecacheMessage,
  ctx: WorkerContext,
): Promise<PrecacheStatusMessage> {
  if (request.type === REPAIR_PRECACHE) await repairPrecache(ctx)
  return precacheStatus(request.nonce, ctx)
}
