import type { CopyKey } from '@/copy/en'

import type {
  AppLine,
  LibraryGateView,
  Readiness,
  SongbookLine,
  StorageErrorReason,
} from './derive'

/**
 * Exhaustive copy maps (PLAN.md §6.3). Each map uses `satisfies`, so a missing or
 * extra state fails typecheck. COPY.md's Incomplete Setup text appears only offline,
 * and only where connecting is actually the next step.
 */
export type RecoveryAction = 'reload' | 'try-again'

export interface CopyEntry {
  readonly title?: CopyKey
  readonly body: CopyKey
  readonly action?: RecoveryAction
}

export interface CopyVariants {
  readonly online: CopyEntry
  readonly offline: CopyEntry
}

function same(entry: CopyEntry): CopyVariants {
  return { online: entry, offline: entry }
}

export const overallCopy = {
  checking: same({ body: 'readiness.checking' }),
  'ready-offline': same({
    title: 'readiness.readyOffline.title',
    body: 'readiness.readyOffline.body',
  }),
} satisfies Record<'checking' | 'ready-offline', CopyVariants>

export const storageErrorCopy = {
  blocked: same({ body: 'storage.blocked' }),
  'reload-required': same({ body: 'storage.reloadRequired', action: 'reload' }),
  unavailable: same({ body: 'storage.unavailable', action: 'try-again' }),
} satisfies Record<StorageErrorReason, CopyVariants>

export const songbookLineCopy = {
  absent: same({ body: 'readiness.notOnDevice' }),
  incomplete: {
    online: { body: 'readiness.notOnDevice' },
    offline: { body: 'readiness.incompleteSetup' },
  },
  complete: same({ body: 'readiness.songbookSaved' }),
} satisfies Record<SongbookLine, CopyVariants>

/**
 * App line. Offline, the next step is connecting so the app can finish saving; that
 * is the app's own sentence (COPY.md's Incomplete Setup names the songbook, so it
 * stays on the songbook line).
 */
export const appLineCopy = {
  verified: same({ body: 'readiness.appSaved' }),
  installing: {
    online: { body: 'readiness.savingApp' },
    offline: { body: 'readiness.appConnectOffline' },
  },
  incomplete: {
    // Try Again asks the worker to save each missing file (with integrity checks).
    online: { body: 'readiness.appIncomplete', action: 'try-again' },
    offline: { body: 'readiness.appConnectOffline' },
  },
  outdated: same({ body: 'readiness.appOutdated', action: 'reload' }),
  // Missing files, and another version already saved and waiting: Try Again cannot
  // help and Reload would stay on this version. Closing its windows is the next step.
  superseded: same({ body: 'readiness.appSuperseded' }),
  // Same build, but this window was loaded outside the saved app (for example, a hard
  // refresh): its next screens are not available offline until it reloads.
  detached: same({ body: 'readiness.appDetached', action: 'reload' }),
  error: {
    online: { body: 'readiness.appError', action: 'try-again' },
    offline: { body: 'readiness.appConnectOffline' },
  },
  unsupported: same({ body: 'readiness.offlineUnavailable' }),
} satisfies Record<AppLine, CopyVariants>

export function pick(variants: CopyVariants, online: boolean): CopyEntry {
  return online ? variants.online : variants.offline
}

/** What LibraryGate shows instead of (or as) its content. */
export function libraryGateCopy(view: LibraryGateView, online: boolean): CopyEntry | null {
  switch (view.kind) {
    case 'storage-error':
      return pick(storageErrorCopy[view.reason], online)
    case 'songbook-line':
      return pick(songbookLineCopy[view.library], online)
    case 'pending':
    case 'content':
      return null
  }
}

export type SettingsReadinessView =
  | { readonly kind: 'overall'; readonly entry: CopyEntry }
  | { readonly kind: 'storage-error'; readonly entry: CopyEntry }
  | { readonly kind: 'lines'; readonly songbook: CopyEntry; readonly app: CopyEntry }

/**
 * Settings shows the overall message for checking, ready-offline and storage
 * errors; for setup-incomplete it shows both lines, songbook first.
 */
export function settingsReadinessView(
  readiness: Readiness,
  online: boolean,
): SettingsReadinessView {
  switch (readiness.state) {
    case 'checking':
    case 'ready-offline':
      return { kind: 'overall', entry: pick(overallCopy[readiness.state], online) }
    case 'storage-error':
      return { kind: 'storage-error', entry: pick(storageErrorCopy[readiness.reason], online) }
    case 'setup-incomplete':
      return {
        kind: 'lines',
        songbook: pick(songbookLineCopy[readiness.library], online),
        app: pick(appLineCopy[readiness.shell], online),
      }
  }
}
