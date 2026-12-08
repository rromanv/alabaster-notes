/**
 * Page ↔ worker messages (PLAN.md §7.3, C1 PLAN.md §5). Uses no DOM-only or worker-only types,
 * so both the `app` and `sw` TypeScript projects compile it.
 */
export const CHECK_PRECACHE = 'ALABASTER_CHECK_PRECACHE'
export const REPAIR_PRECACHE = 'ALABASTER_REPAIR_PRECACHE'
export const PRECACHE_STATUS = 'ALABASTER_PRECACHE_STATUS'
export const APPLY_UPDATE = 'ALABASTER_APPLY_UPDATE'
export const UPDATE_APPLIED = 'ALABASTER_UPDATE_APPLIED'
export const CHECK_PERFORMING = 'ALABASTER_CHECK_PERFORMING'
export const PERFORMING_STATUS = 'ALABASTER_PERFORMING_STATUS'

/** Shared Web Lock held by any window on a `/perform/*` route (C1 AM1). */
export const PERFORMING_LOCK = 'alabaster-performing'

/** Asks the worker to count this build's missing app files. */
export interface CheckPrecacheMessage {
  readonly type: typeof CHECK_PRECACHE
  readonly nonce: string
}

/**
 * Try Again on an incomplete app line: the worker re-fetches each missing file with
 * its integrity hash, stores only verified bytes, then replies like CHECK_PRECACHE.
 */
export interface RepairPrecacheMessage {
  readonly type: typeof REPAIR_PRECACHE
  readonly nonce: string
}

/** Explicit user-triggered Refresh on an Update Ready banner (C1 PERF-08, AM1). */
export interface ApplyUpdateMessage {
  readonly type: typeof APPLY_UPDATE
  readonly nonce: string
  readonly buildId: string
}

export interface PrecacheStatusMessage {
  readonly type: typeof PRECACHE_STATUS
  readonly nonce: string
  readonly buildId: string
  readonly total: number
  readonly missing: number
}

export type ApplyUpdateRefusalReason = 'mismatch' | 'incomplete' | 'performing'

export interface UpdateAppliedMessage {
  readonly type: typeof UPDATE_APPLIED
  readonly nonce: string
  readonly ok: boolean
  readonly reason?: ApplyUpdateRefusalReason
}

export interface CheckPerformingMessage {
  readonly type: typeof CHECK_PERFORMING
  readonly nonce: string
}

export interface PerformingStatusMessage {
  readonly type: typeof PERFORMING_STATUS
  readonly nonce: string
  readonly performing: boolean
}

/** Every message the worker accepts from a WindowClient. */
export type WorkerRequest = CheckPrecacheMessage | RepairPrecacheMessage | ApplyUpdateMessage

export function checkPrecacheMessage(nonce: string): CheckPrecacheMessage {
  return { type: CHECK_PRECACHE, nonce }
}

export function repairPrecacheMessage(nonce: string): RepairPrecacheMessage {
  return { type: REPAIR_PRECACHE, nonce }
}

export function applyUpdateMessage(nonce: string, buildId: string): ApplyUpdateMessage {
  return { type: APPLY_UPDATE, nonce, buildId }
}

export function checkPerformingMessage(nonce: string): CheckPerformingMessage {
  return { type: CHECK_PERFORMING, nonce }
}

export function performingStatusMessage(
  nonce: string,
  performing: boolean,
): PerformingStatusMessage {
  return { type: PERFORMING_STATUS, nonce, performing }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** Parses a page → worker message. Unknown shapes return null and are ignored. */
export function parseWorkerRequest(data: unknown): WorkerRequest | null {
  if (!isRecord(data)) return null
  const { type, nonce } = data
  if (typeof nonce !== 'string' || nonce.length === 0) return null
  if (type === CHECK_PRECACHE) return { type: CHECK_PRECACHE, nonce }
  if (type === REPAIR_PRECACHE) return { type: REPAIR_PRECACHE, nonce }
  if (type === APPLY_UPDATE) {
    const { buildId } = data
    if (typeof buildId !== 'string' || buildId.length === 0) return null
    return { type: APPLY_UPDATE, nonce, buildId }
  }
  return null
}

/** Parses the worker's precache status reply; a wrong nonce or malformed reply returns null. */
export function parsePrecacheStatus(data: unknown, nonce: string): PrecacheStatusMessage | null {
  if (!isRecord(data)) return null
  const { type, buildId, total, missing } = data
  if (type !== PRECACHE_STATUS || data.nonce !== nonce) return null
  if (typeof buildId !== 'string' || !isCount(total) || !isCount(missing) || missing > total) {
    return null
  }
  return { type: PRECACHE_STATUS, nonce, buildId, total, missing }
}

export function parseUpdateApplied(data: unknown, nonce: string): UpdateAppliedMessage | null {
  if (!isRecord(data)) return null
  const { type, ok, reason } = data
  if (type !== UPDATE_APPLIED || data.nonce !== nonce || typeof ok !== 'boolean') return null
  if (
    reason !== undefined &&
    reason !== 'mismatch' &&
    reason !== 'incomplete' &&
    reason !== 'performing'
  ) {
    return null
  }
  return reason === undefined
    ? { type: UPDATE_APPLIED, nonce, ok }
    : { type: UPDATE_APPLIED, nonce, ok, reason }
}

export function parseCheckPerforming(data: unknown): CheckPerformingMessage | null {
  if (!isRecord(data)) return null
  const { type, nonce } = data
  if (type !== CHECK_PERFORMING || typeof nonce !== 'string' || nonce.length === 0) return null
  return { type: CHECK_PERFORMING, nonce }
}

export function parsePerformingStatus(
  data: unknown,
  nonce: string,
): PerformingStatusMessage | null {
  if (!isRecord(data)) return null
  const { type, performing } = data
  if (type !== PERFORMING_STATUS || data.nonce !== nonce || typeof performing !== 'boolean') {
    return null
  }
  return { type: PERFORMING_STATUS, nonce, performing }
}
