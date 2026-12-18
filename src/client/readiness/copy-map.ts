import type { BootstrapState, Session } from '@/bootstrap/runner'
import type { CopyKey, CopyParams } from '@/copy'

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
export type RecoveryAction = 'reload' | 'try-again' | 'sign-in' | 'switch' | 'retry-removal'

export interface CopyEntry {
  readonly title?: CopyKey
  readonly body: CopyKey
  readonly params?: CopyParams
  readonly action?: RecoveryAction
  readonly actionParams?: CopyParams
  /** Shows the download's progress bar under the line. */
  readonly progress?: boolean
}

export interface CopyVariants {
  readonly online: CopyEntry
  readonly offline: CopyEntry
}

function same(entry: CopyEntry): CopyVariants {
  return { online: entry, offline: entry }
}

const overallCopy = {
  checking: same({ body: 'readiness.checking' }),
  'ready-offline': same({
    title: 'readiness.readyOffline.title',
    body: 'readiness.readyOffline.body',
  }),
} satisfies Record<'checking' | 'ready-offline', CopyVariants>

const storageErrorCopy = {
  blocked: same({ body: 'storage.blocked' }),
  'reload-required': same({ body: 'storage.reloadRequired', action: 'reload' }),
  unavailable: same({ body: 'storage.unavailable', action: 'try-again' }),
} satisfies Record<StorageErrorReason, CopyVariants>

const songbookLineCopy = {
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
const appLineCopy = {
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
export function libraryGateCopy(
  view: LibraryGateView,
  online: boolean,
  account?: AccountSignals,
): CopyEntry | null {
  switch (view.kind) {
    case 'storage-error':
      return pick(storageErrorCopy[view.reason], online)
    case 'songbook-line':
      return account === undefined
        ? pick(songbookLineCopy[view.library], online)
        : songbookEntry(view.library, account, online)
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
  account?: AccountSignals,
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
        songbook:
          account === undefined
            ? pick(songbookLineCopy[readiness.library], online)
            : songbookEntry(readiness.library, account, online),
        app: pick(appLineCopy[readiness.shell], online),
      }
  }
}

/** What the songbook line and the account section read (A3 PLAN.md §4.6, C2 AUTH-06). */
export interface AccountSignals {
  readonly session: Session
  readonly bootstrap: BootstrapState
  readonly mismatch: { readonly email: string } | null
  readonly ownerEmail: string | null
  readonly enrollmentPaused?: boolean
  readonly pendingDeletion?: boolean
}

/** A confirmed switch the server could not check: say so, and keep Switch to try again. */
function switchFailureEntry(account: AccountSignals, online: boolean): CopyEntry | null {
  const { mismatch, bootstrap } = account
  if (mismatch === null || (bootstrap !== 'unreachable' && bootstrap !== 'server-error')) {
    return null
  }
  return {
    body: bootstrap === 'unreachable' ? 'enroll.unreachable' : 'enroll.serverError',
    ...(online ? { action: 'switch' as const } : {}),
    actionParams: { current: mismatch.email },
  }
}

/** Sign In needs a connection; it is never offered offline (A3 PLAN.md §15 C6). */
function signInWhen(online: boolean): { readonly action?: RecoveryAction } {
  return online ? { action: 'sign-in' } : {}
}

/**
 * The songbook line for a library that is not complete (A3 PLAN.md §4.6). First match wins. A
 * complete songbook keeps A1's line; its account state lives in the account section only.
 */
export function songbookEntry(
  library: SongbookLine,
  account: AccountSignals,
  online: boolean,
): CopyEntry {
  if (library === 'complete') return pick(songbookLineCopy[library], online)
  // Pending local cleanup from a blocked deletion surfaces both online and offline (C2 AM10).
  if (account.pendingDeletion === true) {
    return { body: 'account.pendingDeletion', action: 'retry-removal' }
  }
  if (account.bootstrap === 'occupied-unverified') {
    return {
      body: 'enroll.occupiedUnverified',
      ...(online ? { action: 'try-again' as const } : {}),
    }
  }
  if (library === 'absent' && account.enrollmentPaused === true) {
    return { body: 'account.removedPaused', ...signInWhen(online) }
  }
  if (!online) return pick(songbookLineCopy[library], online)
  switch (account.session) {
    case 'denied':
      return { body: 'access.denied', action: 'try-again' }
    case 'blocked':
      return { body: 'access.denied', action: 'sign-in' }
    default:
      break
  }
  // A confirmed switch to an account without a songbook stops there; say why (enroll.noLibrary).
  if (account.mismatch !== null && account.bootstrap === 'no-library') {
    return { body: 'enroll.noLibrary' }
  }
  const switchFailure = switchFailureEntry(account, online)
  if (switchFailure !== null) return switchFailure
  if (account.mismatch !== null) {
    return {
      body: 'account.mismatchIncomplete',
      params: { current: account.mismatch.email, owner: account.ownerEmail ?? '' },
      action: 'switch',
      actionParams: { current: account.mismatch.email },
    }
  }
  if (account.session === 'signed-out') return { body: 'enroll.signInToFinish', action: 'sign-in' }
  const bootstrapEntry = (
    {
      'no-library': { body: 'enroll.noLibrary' },
      downloading: { body: 'readiness.downloading', progress: true },
      'retry-wait': { body: 'readiness.downloading', progress: true },
      unreachable: { body: 'enroll.unreachable', action: 'try-again' },
      'server-error': { body: 'enroll.serverError', action: 'try-again' },
      'storage-full': { body: 'enroll.storageFull', action: 'try-again' },
      failed: { body: 'enroll.failed', action: 'try-again' },
      idle: null,
    } satisfies Record<Exclude<BootstrapState, 'occupied-unverified'>, CopyEntry | null>
  )[account.bootstrap]
  if (bootstrapEntry !== null) return bootstrapEntry
  if (account.session === 'unreachable') return { body: 'enroll.unreachable', action: 'try-again' }
  return pick(songbookLineCopy[library], online)
}

/**
 * The account section's notice for a complete songbook (A3 PLAN.md §4.6, §15 C6): it leads with
 * what is safe, never claims a session that does not exist, and is null when nothing needs saying.
 * Incomplete songbooks show these states on the songbook line instead, never twice.
 */
export function accountNotice(account: AccountSignals, online: boolean): CopyEntry | null {
  if (account.mismatch !== null && account.bootstrap === 'no-library') {
    return { title: 'account.safe', body: 'enroll.noLibrary' }
  }
  const switchFailure = switchFailureEntry(account, online)
  if (switchFailure !== null) return switchFailure
  if (account.mismatch !== null) {
    return {
      body: 'account.mismatch',
      params: { current: account.mismatch.email, owner: account.ownerEmail ?? '' },
      ...(online ? { action: 'switch' as const } : {}),
      actionParams: { current: account.mismatch.email },
    }
  }
  switch (account.session) {
    case 'signed-out':
      return { title: 'account.safe', body: 'account.signedOut', ...signInWhen(online) }
    case 'denied':
      return {
        title: 'account.safe',
        body: 'access.denied',
        ...(online ? { action: 'try-again' as const } : {}),
      }
    case 'blocked':
      return { title: 'account.safe', body: 'access.denied', ...signInWhen(online) }
    case 'unknown':
    case 'checking':
    case 'signed-in':
    case 'unreachable':
    case 'offline':
      return null
  }
}
