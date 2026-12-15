import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'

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
export async function readImportSnapshot(
  library: ReturnType<typeof useLibraryStore>,
): Promise<LocalImportSnapshot | null> {
  const handle = library.access()?.library() ?? null
  const db = handle?.db ?? null
  if (handle === null || db === null || handle.state !== 'open') return null
  try {
    return await readLocalImportSnapshot(db)
  } catch {
    handle.markUnavailable()
    return null
  }
}
