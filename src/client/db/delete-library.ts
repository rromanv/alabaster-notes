import type { IndexedDbDeps } from './factory'
import { LIBRARY_DB_PREFIX, libraryDbName } from './names'

export type DeleteLibraryOutcome = 'deleted' | 'blocked' | 'failed'

export interface DeleteLibraryResult {
  readonly outcome: DeleteLibraryOutcome
  /** Resolves `true` if a `blocked` native delete request succeeds later once connections close. */
  readonly lateDeleted?: Promise<boolean>
}

export const DEFAULT_BLOCKED_TIMEOUT_MS = 3_000

/**
 * The ONLY module in `src/client/` permitted to call `indexedDB.deleteDatabase` (C2 AUTH-06,
 * enforced by `eslint.config.ts`). Strictly refuses any name outside `alabaster-library-*` so
 * `alabaster-device` can never be deleted. Uses the raw `IDBFactory` (the guarded Dexie factory
 * forbids deletion).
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
  return new Promise<DeleteLibraryResult>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let resolveLate: ((deleted: boolean) => void) | null = null
    const lateDeleted = new Promise<boolean>((res) => {
      resolveLate = res
    })

    const finish = (outcome: DeleteLibraryOutcome): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (!settled) {
        settled = true
        if (outcome === 'blocked') resolve({ outcome, lateDeleted })
        else {
          resolveLate?.(outcome === 'deleted')
          resolve({ outcome })
        }
        return
      }
      if (outcome === 'deleted') resolveLate?.(true)
      else if (outcome === 'failed') resolveLate?.(false)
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
    request.addEventListener('blocked', () => {
      if (settled || timer !== null) return
      timer = setTimeout(() => {
        finish('blocked')
      }, blockedTimeoutMs)
    })
  })
}
