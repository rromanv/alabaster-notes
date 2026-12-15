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
export const OCR_ASSETS_STATUS = 'ALABASTER_OCR_ASSETS_STATUS'
export const OCR_ASSETS_STATUS_REPLY = 'ALABASTER_OCR_ASSETS_STATUS_REPLY'
export const OCR_UNAVAILABLE = 'ALABASTER_OCR_UNAVAILABLE'
export const DOWNLOAD_OCR_ASSETS = 'ALABASTER_DOWNLOAD_OCR_ASSETS'
export const OCR_DOWNLOAD_PROGRESS = 'ALABASTER_OCR_DOWNLOAD_PROGRESS'
export const OCR_DOWNLOAD_DONE = 'ALABASTER_OCR_DOWNLOAD_DONE'
export const REMOVE_OCR_ASSETS = 'ALABASTER_REMOVE_OCR_ASSETS'

/** Shared Web Lock held by any window on a `/perform/*` route (C1 AM1). */
export const PERFORMING_LOCK = 'alabaster-performing'

export type OcrPackId = 'pdf' | 'core' | 'eng' | 'spa'
export const OCR_PACK_IDS: readonly OcrPackId[] = ['pdf', 'core', 'eng', 'spa']

export type OcrDownloadErrorReason = 'offline' | 'auth' | 'storage-full' | 'performing' | 'failed'

export interface OcrPackBytes {
  readonly pdf: number
  readonly core: number
  readonly eng: number
  readonly spa: number
}

export interface OcrAssetsSnapshot {
  readonly pdf: boolean
  readonly core: boolean
  readonly eng: boolean
  readonly spa: boolean
  readonly cachedBytes: number
  readonly packBytes: OcrPackBytes
}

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

export interface OcrAssetsStatusRequest {
  readonly type: typeof OCR_ASSETS_STATUS
  readonly nonce: string
  readonly simd: boolean
}

export interface OcrAssetsStatusReply extends OcrAssetsSnapshot {
  readonly type: typeof OCR_ASSETS_STATUS_REPLY
  readonly nonce: string
}

export interface DownloadOcrAssetsRequest {
  readonly type: typeof DOWNLOAD_OCR_ASSETS
  readonly buildId: string
  readonly nonce: string
  readonly packs: readonly OcrPackId[]
  readonly simd: boolean
}

export interface OcrDownloadProgressMessage {
  readonly type: typeof OCR_DOWNLOAD_PROGRESS
  readonly nonce: string
  readonly completed: number
  readonly total: number
  readonly bytesLoaded: number
  readonly bytesTotal: number
}

export interface OcrDownloadDoneMessage {
  readonly type: typeof OCR_DOWNLOAD_DONE
  readonly nonce: string
  readonly ok: boolean
  readonly status: OcrAssetsSnapshot
  readonly reason?: OcrDownloadErrorReason
}

export interface RemoveOcrAssetsRequest {
  readonly type: typeof REMOVE_OCR_ASSETS
  readonly buildId: string
  readonly nonce: string
  readonly packs: readonly OcrPackId[]
  readonly simd: boolean
}

/** Every message the worker accepts from a WindowClient. */
export type WorkerRequest =
  | CheckPrecacheMessage
  | RepairPrecacheMessage
  | ApplyUpdateMessage
  | CheckPerformingMessage
  | OcrAssetsStatusRequest
  | DownloadOcrAssetsRequest
  | RemoveOcrAssetsRequest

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

export function ocrAssetsStatusMessage(nonce: string, simd: boolean): OcrAssetsStatusRequest {
  return { type: OCR_ASSETS_STATUS, nonce, simd }
}

export function downloadOcrAssetsMessage(
  nonce: string,
  packs: readonly OcrPackId[],
  simd: boolean,
): DownloadOcrAssetsRequest {
  return { type: DOWNLOAD_OCR_ASSETS, buildId: __BUILD_ID__, nonce, packs, simd }
}

export function removeOcrAssetsMessage(
  nonce: string,
  packs: readonly OcrPackId[],
  simd: boolean,
): RemoveOcrAssetsRequest {
  return { type: REMOVE_OCR_ASSETS, buildId: __BUILD_ID__, nonce, packs, simd }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function parsePackList(value: unknown): OcrPackId[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const out: OcrPackId[] = []
  for (const item of value) {
    if (item !== 'pdf' && item !== 'core' && item !== 'eng' && item !== 'spa') return null
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function parseOcrSnapshot(value: unknown): OcrAssetsSnapshot | null {
  if (!isRecord(value)) return null
  const { pdf, core, eng, spa, cachedBytes, packBytes } = value
  if (
    typeof pdf !== 'boolean' ||
    typeof core !== 'boolean' ||
    typeof eng !== 'boolean' ||
    typeof spa !== 'boolean' ||
    !isCount(cachedBytes) ||
    !isRecord(packBytes)
  ) {
    return null
  }
  if (
    !isCount(packBytes.pdf) ||
    !isCount(packBytes.core) ||
    !isCount(packBytes.eng) ||
    !isCount(packBytes.spa)
  ) {
    return null
  }
  return {
    pdf,
    core,
    eng,
    spa,
    cachedBytes,
    packBytes: {
      pdf: packBytes.pdf,
      core: packBytes.core,
      eng: packBytes.eng,
      spa: packBytes.spa,
    },
  }
}

/** Parses a page → worker message. Unknown shapes return null and are ignored. */
export function parseWorkerRequest(data: unknown): WorkerRequest | null {
  if (!isRecord(data)) return null
  const { type, nonce } = data
  if (typeof nonce !== 'string' || nonce.length === 0) return null
  if (type === CHECK_PRECACHE) return { type: CHECK_PRECACHE, nonce }
  if (type === REPAIR_PRECACHE) return { type: REPAIR_PRECACHE, nonce }
  if (type === CHECK_PERFORMING) return { type, nonce }
  if (type === APPLY_UPDATE) {
    const { buildId } = data
    if (typeof buildId !== 'string' || buildId.length === 0) return null
    return { type: APPLY_UPDATE, nonce, buildId }
  }
  if (type === OCR_ASSETS_STATUS) {
    if (typeof data.simd !== 'boolean') return null
    return { type: OCR_ASSETS_STATUS, nonce, simd: data.simd }
  }
  if (type === DOWNLOAD_OCR_ASSETS || type === REMOVE_OCR_ASSETS) {
    const packs = parsePackList(data.packs)
    const { buildId, simd } = data
    if (packs === null || typeof simd !== 'boolean' || typeof buildId !== 'string' || !buildId)
      return null
    return { type, buildId, nonce, packs, simd }
  }
  return null
}

export function parseOcrAssetsStatusReply(
  data: unknown,
  nonce: string,
): OcrAssetsStatusReply | null {
  if (!isRecord(data) || data.type !== OCR_ASSETS_STATUS_REPLY || data.nonce !== nonce) return null
  const snapshot = parseOcrSnapshot(data)
  if (snapshot === null) return null
  return { type: OCR_ASSETS_STATUS_REPLY, nonce, ...snapshot }
}

const OCR_ERROR_REASONS = new Set<OcrDownloadErrorReason>([
  'offline',
  'auth',
  'storage-full',
  'performing',
  'failed',
])

export function parseOcrDownloadMessage(
  data: unknown,
  nonce: string,
): OcrDownloadProgressMessage | OcrDownloadDoneMessage | null {
  if (!isRecord(data) || data.nonce !== nonce) return null
  if (data.type === OCR_DOWNLOAD_PROGRESS) {
    const { completed, total, bytesLoaded, bytesTotal } = data
    if (!isCount(completed) || !isCount(total) || !isCount(bytesLoaded) || !isCount(bytesTotal)) {
      return null
    }
    return { type: OCR_DOWNLOAD_PROGRESS, nonce, completed, total, bytesLoaded, bytesTotal }
  }
  if (data.type === OCR_DOWNLOAD_DONE) {
    const { ok, reason } = data
    const status = parseOcrSnapshot(data.status)
    if (typeof ok !== 'boolean' || status === null) return null
    if (
      reason !== undefined &&
      (typeof reason !== 'string' || !OCR_ERROR_REASONS.has(reason as OcrDownloadErrorReason))
    ) {
      return null
    }
    return reason === undefined
      ? { type: OCR_DOWNLOAD_DONE, nonce, ok, status }
      : { type: OCR_DOWNLOAD_DONE, nonce, ok, status, reason: reason as OcrDownloadErrorReason }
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
