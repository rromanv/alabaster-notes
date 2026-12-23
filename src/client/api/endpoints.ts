import {
  DeviceResponseSchema,
  type DeviceRegisterRequest,
  type DeviceResponse,
} from '../../shared/api/devices'
import { MeResponseSchema, type MeResponse } from '../../shared/api/me'
import {
  ScanExtractResponseSchema,
  type ScanExtractRequest,
  type ScanExtractResponse,
} from '../../shared/api/scan'
import { SnapshotPageSchema, type SnapshotPage } from '../../shared/api/snapshot'
import {
  ChangesResponseSchema,
  PushResponseSchema,
  type ChangesQuery,
  type ChangesResponse,
  type PushRequest,
  type PushResponse,
} from '../../shared/api/sync'
import { apiRequest, type ApiOutcome, type HttpDeps } from './http'
import {
  V2PageSchema,
  V2ResponseSchema,
  V2StatusSchema,
  type V2Push,
  type V2Read,
} from '../../shared/api/sync-v2'

export function getReplicaPage(deps: HttpDeps, body: V2Read, signal: AbortSignal) {
  return apiRequest(deps, '/api/sync/v2/page', V2PageSchema, {
    method: 'POST',
    body,
    signal,
    portable: true,
  })
}
export function pushCommands(deps: HttpDeps, body: V2Push, signal: AbortSignal) {
  return apiRequest(deps, '/api/sync/v2/push', V2ResponseSchema, {
    method: 'POST',
    body,
    signal,
    portable: true,
  })
}
export function commandStatus(deps: HttpDeps, body: V2Push, signal: AbortSignal) {
  return apiRequest(deps, '/api/sync/v2/status', V2StatusSchema, {
    method: 'POST',
    body,
    signal,
    portable: true,
  })
}

export function getMe(deps: HttpDeps, signal?: AbortSignal): Promise<ApiOutcome<MeResponse>> {
  return apiRequest(deps, '/api/me', MeResponseSchema, { signal })
}

export function registerDevice(
  deps: HttpDeps,
  body: DeviceRegisterRequest,
  signal?: AbortSignal,
): Promise<ApiOutcome<DeviceResponse>> {
  return apiRequest(deps, '/api/devices', DeviceResponseSchema, { method: 'POST', body, signal })
}

export interface SnapshotPageRequest {
  readonly libraryId: string
  /** Both or neither: the first page sends neither. */
  readonly next?: { readonly cursor: string; readonly after: string }
}

export function getSnapshotPage(
  deps: HttpDeps,
  request: SnapshotPageRequest,
  signal?: AbortSignal,
): Promise<ApiOutcome<SnapshotPage>> {
  const query = new URLSearchParams({ libraryId: request.libraryId })
  if (request.next !== undefined) {
    query.set('cursor', request.next.cursor)
    query.set('after', request.next.after)
  }
  return apiRequest(deps, `/api/sync/snapshot?${query.toString()}`, SnapshotPageSchema, { signal })
}

export function pushSyncBatch(
  deps: HttpDeps,
  body: PushRequest,
  signal?: AbortSignal,
): Promise<ApiOutcome<PushResponse>> {
  return apiRequest(deps, '/api/sync/push', PushResponseSchema, { method: 'POST', body, signal })
}

export function getSyncChanges(
  deps: HttpDeps,
  request: ChangesQuery,
  signal?: AbortSignal,
): Promise<ApiOutcome<ChangesResponse>> {
  const query = new URLSearchParams({ libraryId: request.libraryId, cursor: request.cursor })
  return apiRequest(deps, `/api/sync/changes?${query.toString()}`, ChangesResponseSchema, {
    signal,
  })
}

/** Smart Scan vision calls take 6–15s on Workers AI, so give them a 45s client budget. */
export const SMART_SCAN_TIMEOUT_MS = 45_000

export function extractScanPage(
  deps: HttpDeps,
  body: ScanExtractRequest,
  signal?: AbortSignal,
): Promise<ApiOutcome<ScanExtractResponse>> {
  return apiRequest(
    { ...deps, timeoutMs: deps.timeoutMs ?? SMART_SCAN_TIMEOUT_MS },
    '/api/scan/extract',
    ScanExtractResponseSchema,
    { method: 'POST', body, signal },
  )
}

/** The URL Sign In navigates to (A3 PLAN.md §4.6): outside the service worker, back via 303. */
export const SIGN_IN_PATH = '/api/me'

/** The URL Sign Out navigates to (C2 AUTH-06): Cloudflare Access logout, leaving local data intact. */
export const SIGN_OUT_PATH = '/cdn-cgi/access/logout'
