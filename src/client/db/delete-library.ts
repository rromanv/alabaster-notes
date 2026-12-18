import type { IndexedDbDeps } from './factory'
import { LIBRARY_DB_PREFIX, libraryDbName } from './names'

export type DeleteLibraryOutcome = 'deleted' | 'blocked' | 'failed'

export interface DeleteLibraryResult {
  readonly outcome: DeleteLibraryOutcome
  /** Resolves `true` if a `blocked` native delete request succeeds later once connections close. */
  readonly lateDeleted?: Promise<boolean>
}

export const DEFAULT_BLOCKED_TIMEOUT_MS = 3_000

/** Tracks in-flight blocked deletes per `(IDBFactory, dbName)` so retries never pile up behind one. */
const inFlightDeletes = new WeakMap<IDBFactory, Map<string, Promise<boolean>>>()

export function deletingLibrary(
  deps: Pick<IndexedDbDeps, 'indexedDB'>,
  libraryId: string,
): boolean {
  return inFlightDeletes.get(deps.indexedDB)?.has(libraryDbName(libraryId)) === true
}

function trackedMapFor(idb: IDBFactory): Map<string, Promise<boolean>> {
  let map = inFlightDeletes.get(idb)
  if (map === undefined) {
    map = new Map()
    inFlightDeletes.set(idb, map)
  }
  return map
}

/**
 * The ONLY module in `src/client/` permitted to call `indexedDB.deleteDatabase` (C2 AUTH-06,
 * enforced by `eslint.config.ts`). Strictly refuses any name outside `alabaster-library-*` so
 * `alabaster-device` can never be deleted. Bounds wait from request submission and coalesces
 * retries behind any already-queued native delete so `ACCOUNT_LOCK` can never stall (Sol R2 #2).
 */
export function deleteLibraryDatabase(
  deps: Pick<IndexedDbDeps, 'indexedDB'>,
  libraryId: string,
  blockedTimeoutMs: number = DEFAULT_BLOCKED_TIMEOUT_MS,
): Promise<DeleteLibraryResult> {
  const name = libraryDbName(libraryId)
  if (!name.startsWith(LIBRARY_DB_PREFIX) || libraryId.trim() === '') {
    return Promise.resolve({ outcome: 'failed' })
  }

  const tracked = trackedMapFor(deps.indexedDB)
  const existing = tracked.get(name)
  if (existing !== undefined) {
    // An earlier native delete is still queued/blocked: race it briefly without stalling ACCOUNT_LOCK.
    return new Promise<DeleteLibraryResult>((resolve) => {
      let done = false
      const waitMs = Math.min(blockedTimeoutMs, 50)
      const timer = setTimeout(() => {
        if (done) return
        done = true
        resolve({ outcome: 'blocked', lateDeleted: existing })
      }, waitMs)
      void existing.then((ok) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ outcome: ok ? 'deleted' : 'failed' })
      })
    })
  }

  return new Promise<DeleteLibraryResult>((resolve) => {
    let settled = false
    let resolveLate: ((deleted: boolean) => void) | null = null
    const lateDeleted = new Promise<boolean>((res) => {
      resolveLate = res
    })
    tracked.set(name, lateDeleted)

    const cleanupTracked = (): void => {
      if (tracked.get(name) === lateDeleted) tracked.delete(name)
    }

    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      finish('blocked')
    }, blockedTimeoutMs)

    const finish = (outcome: DeleteLibraryOutcome): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (!settled) {
        settled = true
        if (outcome === 'blocked') {
          resolve({ outcome, lateDeleted })
        } else {
          cleanupTracked()
          resolveLate?.(outcome === 'deleted')
          resolve({ outcome })
        }
        return
      }
      if (outcome === 'deleted' || outcome === 'failed') {
        cleanupTracked()
        resolveLate?.(outcome === 'deleted')
      }
    }

    let request: IDBOpenDBRequest
    try {
      request = deps.indexedDB.deleteDatabase(name)
    } catch {
      finish('failed')
      return
    }

    request.addEventListener('success', () => {
      finish('deleted')
    })
    request.addEventListener('error', () => {
      finish('failed')
    })
  })
}
