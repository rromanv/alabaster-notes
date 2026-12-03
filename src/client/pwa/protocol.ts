/**
 * Page ↔ worker messages (PLAN.md §7.3). Uses no DOM-only or worker-only types,
 * so both the `app` and `sw` TypeScript projects compile it.
 */
export const CHECK_PRECACHE = 'ALABASTER_CHECK_PRECACHE'
export const PRECACHE_STATUS = 'ALABASTER_PRECACHE_STATUS'

export interface CheckPrecacheMessage {
  readonly type: typeof CHECK_PRECACHE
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
export type WorkerRequest = CheckPrecacheMessage

export function checkPrecacheMessage(nonce: string): CheckPrecacheMessage {
  return { type: CHECK_PRECACHE, nonce }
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
  if (data.type === CHECK_PRECACHE && typeof data.nonce === 'string' && data.nonce.length > 0) {
    return { type: CHECK_PRECACHE, nonce: data.nonce }
  }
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
