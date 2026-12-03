import type { DatabaseState } from '@/db/open'

/**
 * Readiness derivation (PLAN.md §6). Pure: signals in, a discriminated union out.
 *
 * `detached`: the saved app is this build and complete, but this window was loaded
 * outside it (for example, a hard refresh), so the window is not offline-capable
 * until it reloads (PLAN.md §17 A9, PR Council Round 1).
 *
 * `superseded`: the saved app is missing files, and another version (usually newer;
 * older after a rollback) has finished saving and waits for this version's windows
 * to close. The browser switches when they close; nothing here forces it (no
 * skipWaiting; PR Council Round 2).
 */
export type ShellState =
  | 'checking'
  | 'unsupported'
  | 'installing'
  | 'verified'
  | 'incomplete'
  | 'superseded'
  | 'outdated'
  | 'detached'
  | 'error'

/** The device registry is create-or-open, so it never reports `absent`. */
export type DeviceDatabaseState = Exclude<DatabaseState, 'absent'>

export type LibraryState = 'unknown' | 'absent' | 'incomplete' | 'complete'

export type StorageErrorReason = 'blocked' | 'reload-required' | 'unavailable'

export type SongbookLine = Exclude<LibraryState, 'unknown'>

export type AppLine = Exclude<ShellState, 'checking'>

export interface ReadinessSignals {
  readonly shell: ShellState
  readonly database: DeviceDatabaseState
  readonly library: LibraryState
}

export type Readiness =
  | { readonly state: 'checking' }
  | { readonly state: 'ready-offline' }
  | { readonly state: 'storage-error'; readonly reason: StorageErrorReason }
  | {
      readonly state: 'setup-incomplete'
      readonly library: SongbookLine
      readonly shell: AppLine
    }

function storageError(database: DeviceDatabaseState): StorageErrorReason | null {
  switch (database) {
    case 'blocked':
      return 'blocked'
    case 'newer-version':
    case 'closed-by-newer-version':
      return 'reload-required'
    case 'unavailable':
      return 'unavailable'
    case 'opening':
    case 'open':
    case 'reconnecting':
    case 'suspended':
      return null
  }
}

/** The first matching rule wins (PLAN.md §6.2). */
export function deriveReadiness(signals: ReadinessSignals): Readiness {
  const reason = storageError(signals.database)
  if (reason !== null) return { state: 'storage-error', reason }
  if (signals.database !== 'open') return { state: 'checking' }

  const { library, shell } = signals
  if (library === 'unknown' || shell === 'checking') return { state: 'checking' }
  // The only path to ready-offline. A1 never reports a library as complete.
  if (shell === 'verified' && library === 'complete') return { state: 'ready-offline' }
  return { state: 'setup-incomplete', library, shell }
}

export type LibraryGateView =
  | { readonly kind: 'storage-error'; readonly reason: StorageErrorReason }
  | { readonly kind: 'pending' }
  | { readonly kind: 'content' }
  | { readonly kind: 'songbook-line'; readonly library: Exclude<SongbookLine, 'complete'> }

/**
 * LibraryGate depends only on the database and library signals, never on the shell,
 * so a slow worker never delays library content (PLAN.md §6.3).
 */
export function deriveLibraryGate(
  database: DeviceDatabaseState,
  library: LibraryState,
): LibraryGateView {
  const reason = storageError(database)
  if (reason !== null) return { kind: 'storage-error', reason }
  if (database !== 'open' || library === 'unknown') return { kind: 'pending' }
  if (library === 'complete') return { kind: 'content' }
  return { kind: 'songbook-line', library }
}
