import {
  DeviceResponseSchema,
  type DeviceRegisterRequest,
  type DeviceResponse,
} from '../../shared/api/devices'
import { MeResponseSchema, type MeResponse } from '../../shared/api/me'
import { SnapshotPageSchema, type SnapshotPage } from '../../shared/api/snapshot'
import { apiRequest, type ApiOutcome, type HttpDeps } from './http'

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

/** The URL Sign In navigates to (A3 PLAN.md §4.6): outside the service worker, back via 303. */
export const SIGN_IN_PATH = '/api/me'

/** The URL Sign Out navigates to (C2 AUTH-06): Cloudflare Access logout, leaving local data intact. */
export const SIGN_OUT_PATH = '/cdn-cgi/access/logout'
