import { onScopeDispose, ref, watch, type Ref } from 'vue'

import type { LibrarySession } from '@/db/library/access'
import { observe, type Observer } from '@/db/library/live'
import {
  PREFERENCE_DEFAULTS,
  readPreference,
  writePreference,
  type PreferenceKey,
  type PreferenceValue,
} from '@/db/library/preferences'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

export interface PreferenceOptions {
  readonly debounceMs?: number
}

/**
 * One device preference, kept live (B3 PLAN.md §6.4, C1 PLAN.md §2.2, AM6). Optional debouncing
 * holds the pending local value until the flushed write settles so liveQuery updates never snap
 * controls back; pending writes flush using their captured session on unmount and clear on switch.
 */
export function usePreference<K extends PreferenceKey>(
  key: K,
  options: PreferenceOptions = {},
): { value: Ref<PreferenceValue<K>>; set: (next: PreferenceValue<K>) => Promise<void> } {
  const library = useLibraryStore()
  const readiness = useReadinessStore()
  const value = ref(PREFERENCE_DEFAULTS[key]) as Ref<PreferenceValue<K>>
  const debounceMs = options.debounceMs ?? 0

  let observer: Observer | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { session: LibrarySession; value: PreferenceValue<K> } | null = null
  let inFlight = 0

  const clearPending = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pending = null
  }

  const commit = async (session: LibrarySession, next: PreferenceValue<K>): Promise<void> => {
    const access = library.access()
    if (access === null) return
    inFlight += 1
    try {
      await writePreference(access, session, key, next)
    } finally {
      inFlight -= 1
    }
  }

  const flush = (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const work = pending
    pending = null
    if (work === null) return Promise.resolve()
    return commit(work.session, work.value)
  }

  const start = (): void => {
    clearPending()
    observer?.stop()
    observer = null
    const access = library.access()
    const session = library.session
    if (access === null || session === null) {
      value.value = PREFERENCE_DEFAULTS[key]
      return
    }
    observer = observe(
      () => access.library(),
      (db) => readPreference(db, session.libraryId, key),
      (next) => {
        // Hold local control state while a debounced or in-flight write for this key settles.
        if (pending !== null || inFlight > 0) return
        value.value = next
      },
      () => undefined,
    )
  }

  watch(() => library.session, start, { immediate: true })
  onScopeDispose(() => {
    void flush()
    observer?.stop()
  })

  async function set(next: PreferenceValue<K>): Promise<void> {
    if (readiness.resuming) return
    value.value = next
    const session = library.session
    if (session === null) return
    if (debounceMs <= 0) {
      await commit(session, next)
      return
    }
    pending = { session, value: next }
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, debounceMs)
  }

  return { value, set }
}
