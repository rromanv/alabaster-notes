/**
 * Page ↔ worker messages (PLAN.md §7.3). Uses no DOM-only or worker-only types,
 * so both the `app` and `sw` TypeScript projects compile it.
 */
export const CHECK_PRECACHE = 'ALABASTER_CHECK_PRECACHE'
export const REPAIR_PRECACHE = 'ALABASTER_REPAIR_PRECACHE'
export const PRECACHE_STATUS = 'ALABASTER_PRECACHE_STATUS'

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

export interface PrecacheStatusMessage {
  readonly type: typeof PRECACHE_STATUS
  readonly nonce: string
  readonly buildId: string
  readonly total: number
  readonly missing: number
}

/** Every message the worker accepts. */
export type WorkerRequest = CheckPrecacheMessage | RepairPrecacheMessage

export function checkPrecacheMessage(nonce: string): CheckPrecacheMessage {
  return { type: CHECK_PRECACHE, nonce }
}

export function repairPrecacheMessage(nonce: string): RepairPrecacheMessage {
  return { type: REPAIR_PRECACHE, nonce }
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
  return null
}

/** Parses the worker's reply; a wrong nonce or malformed reply returns null. */
export function parsePrecacheStatus(data: unknown, nonce: string): PrecacheStatusMessage | null {
  if (!isRecord(data)) return null
  const { type, buildId, total, missing } = data
  if (type !== PRECACHE_STATUS || data.nonce !== nonce) return null
  if (typeof buildId !== 'string' || !isCount(total) || !isCount(missing) || missing > total) {
    return null
  }
  return { type: PRECACHE_STATUS, nonce, buildId, total, missing }
}
