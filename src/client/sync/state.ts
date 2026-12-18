import type { BootstrapState, Mismatch, Session } from '@/bootstrap/runner'
import type { DeviceDatabaseState, StorageErrorReason } from '@/readiness/derive'

/**
 * Exhaustive 14-state `OFF-05` sync status precedence table (C3 PLAN.md §3.4, AM6, AM12).
 * Pure function over account + readiness + library sync signals so Settings → Sync, `AppShell`,
 * and conflict recovery always agree on the highest-priority state.
 */
export type SyncPhase = 'idle' | 'syncing' | 'paused' | 'error'

export type SyncErrorReason =
  | 'unreachable'
  | 'server-error'
  | 'validation'
  | 'failed-items'
  | 'locks-unavailable'
  | 'storage-full'
  | null

export type SyncStatusKind =
  | 'storage-error'
  | 'storage-full'
  | 'denied'
  | 'blocked'
  | 'mismatch'
  | 'auth-required'
  | 'conflict'
  | 'syncing'
  | 'paused'
  | 'error'
  | 'offline'
  | 'pending'
  | 'up-to-date'
  | 'idle'

export interface SyncStatusInput {
  readonly online: boolean
  readonly database: DeviceDatabaseState
  readonly libraryStorage: StorageErrorReason | null
  readonly performanceActive: boolean
  readonly session: Session
  readonly bootstrap: BootstrapState
  readonly mismatch: Mismatch | null
  readonly syncPhase: SyncPhase
  readonly ownershipBlocked?: boolean
  readonly syncError: SyncErrorReason
  readonly retryCoolingDown?: boolean
  readonly pendingCount: number
  readonly failedCount: number
  readonly conflictCount: number
  readonly lastSyncedAt: number | null
  readonly pullIncomplete: boolean
  readonly resyncRequired: boolean
}

export interface SyncStatusView {
  readonly kind: SyncStatusKind
  readonly pendingCount: number
  readonly failedCount: number
  readonly conflictCount: number
  readonly lastSyncedAt: number | null
  readonly errorReason: SyncErrorReason
}

function isDatabaseStorageError(database: DeviceDatabaseState): boolean {
  return (
    database === 'unavailable' ||
    database === 'blocked' ||
    database === 'newer-version' ||
    database === 'closed-by-newer-version'
  )
}

/** Resolves the single authoritative `OFF-05` sync status in strict priority order. */
export function deriveSyncStatus(input: SyncStatusInput): SyncStatusView {
  const base = {
    pendingCount: input.pendingCount,
    failedCount: input.failedCount,
    conflictCount: input.conflictCount,
    lastSyncedAt: input.lastSyncedAt,
    errorReason: input.syncError,
  } as const

  if (isDatabaseStorageError(input.database) || input.libraryStorage !== null) {
    return { ...base, kind: 'storage-error' }
  }
  if (input.syncError === 'storage-full' || input.bootstrap === 'storage-full') {
    return { ...base, kind: 'storage-full' }
  }
  if (input.session === 'denied') return { ...base, kind: 'denied' }
  if (input.session === 'blocked') return { ...base, kind: 'blocked' }
  if (input.mismatch !== null) return { ...base, kind: 'mismatch' }
  if (input.session === 'signed-out') return { ...base, kind: 'auth-required' }
  if (input.conflictCount > 0) return { ...base, kind: 'conflict' }
  if (input.syncPhase === 'syncing') return { ...base, kind: 'syncing' }
  if (
    input.syncPhase === 'paused' ||
    input.retryCoolingDown === true ||
    input.session === 'unreachable' ||
    input.performanceActive
  ) {
    return { ...base, kind: 'paused' }
  }
  if (input.ownershipBlocked === true || input.syncPhase === 'error' || input.failedCount > 0) {
    const fallback = input.failedCount > 0 ? 'failed-items' : 'server-error'
    const specific = input.syncError === 'locks-unavailable' || input.syncError === 'validation'
    const reason = input.ownershipBlocked && !specific ? fallback : (input.syncError ?? fallback)
    return { ...base, kind: 'error', errorReason: reason }
  }
  if (!input.online || input.session === 'offline') return { ...base, kind: 'offline' }
  if (input.pendingCount > 0 || input.pullIncomplete || input.resyncRequired) {
    return { ...base, kind: 'pending' }
  }
  if (input.lastSyncedAt !== null && input.session === 'signed-in') {
    return { ...base, kind: 'up-to-date' }
  }
  return { ...base, kind: 'idle' }
}
