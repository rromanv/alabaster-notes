import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'

import { ACCOUNT_LOCK } from '@/db/library/access'
import type { WriteDeps } from '@/db/library/operations'
import { checkIdentity } from '@/db/library/writes'
import {
  observe,
  readLocalImportSnapshot,
  readSetlistDetail,
  readSetlists,
  type LocalImportSnapshot,
  type Observer,
  type ResolvedSetlistEntry,
  type SetlistDetail,
  type SetlistListItem,
} from '@/db/library/live'
import { useLibraryStore } from '@/stores/library'

export function useSetlists(): Ref<readonly SetlistListItem[] | null> {
  const library = useLibraryStore()
  const items = shallowRef<readonly SetlistListItem[] | null>(null)
  let observer: Observer | null = null

  const start = (): void => {
    observer?.stop()
    observer = null
    const access = library.access()
    const owner = library.session
    if (access === null || owner === null) {
      items.value = null
      return
    }
    observer = observe(
      () => access.library(),
      (db) => readSetlists(db, owner),
      (next) => {
        items.value = next
      },
      () => {
        access.library()?.markUnavailable()
      },
    )
  }

  watch(() => library.session, start, { immediate: true })
  onScopeDispose(() => observer?.stop())
  return items
}

export function useSetlistDetail(setlistId: Ref<string>): Ref<SetlistDetail | null> {
  const library = useLibraryStore()
  const detail = shallowRef<SetlistDetail | null>(null)
  let observer: Observer | null = null

  const start = (): void => {
    observer?.stop()
    observer = null
    const access = library.access()
    const id = setlistId.value
    if (detail.value?.setlist?.id !== id) detail.value = null
    if (access === null || library.session === null || id === '') {
      detail.value = null
      return
    }
    observer = observe(
      () => access.library(),
      readSetlistDetail(id, library.session),
      (next) => {
        detail.value = next
      },
      () => {
        access.library()?.markUnavailable()
      },
    )
  }

  watch([() => library.session, setlistId], start, { immediate: true })
  onScopeDispose(() => observer?.stop())
  return detail
}

/** Resolves missing-entry name precedence (C1 PLAN.md §2.2): DB record → entry snapshot → fallback. */
export function missingArrangementName(entry: ResolvedSetlistEntry, fallback: string): string {
  return entry.arrangement?.name ?? entry.entry.arrangementName ?? fallback
}

/** Reads a full local snapshot (including tombstones) for planning a setlist import. */
export async function readImportSnapshot(deps: WriteDeps): Promise<LocalImportSnapshot | null> {
  const { access, session } = deps
  const handle = access.library()
  const db = handle?.db
  if (!handle || !db || handle.state !== 'open') return null
  const read = async () => {
    if ((await checkIdentity(access, session)) !== db) return null
    const result = await readLocalImportSnapshot(db, session)
    return access.library() === handle && handle.db === db && handle.state === 'open'
      ? result
      : null
  }
  try {
    return await (access.locks
      ? access.locks.request(ACCOUNT_LOCK, { mode: 'shared' }, read)
      : read())
  } catch {
    // A refused match is not evidence that readable local storage is unavailable.
    return null
  }
}
