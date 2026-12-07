import { onScopeDispose, ref, watch, type Ref } from 'vue'

import { observe, type Observer } from '@/db/library/live'
import {
  PREFERENCE_DEFAULTS,
  readPreference,
  writePreference,
  type PreferenceKey,
  type PreferenceValue,
} from '@/db/library/preferences'
import { useLibraryStore } from '@/stores/library'

/**
 * One device preference, kept live (B3 PLAN.md §6.4). It reads the default until the songbook is
 * read; `set` shows the new value at once and saves it. A preference that can't be saved stays as
 * chosen for this screen only: it never blocks the editor.
 */
export function usePreference<K extends PreferenceKey>(
  key: K,
): { value: Ref<PreferenceValue<K>>; set: (next: PreferenceValue<K>) => Promise<void> } {
  const library = useLibraryStore()
  const value = ref(PREFERENCE_DEFAULTS[key]) as Ref<PreferenceValue<K>>
  let observer: Observer | null = null
  const start = (): void => {
    observer?.stop()
    observer = null
    const access = library.access()
    const session = library.session
    if (access === null || session === null) return
    observer = observe(
      () => access.library(),
      (db) => readPreference(db, session.libraryId, key),
      (next) => {
        value.value = next
      },
      () => undefined,
    )
  }
  watch(() => library.session, start, { immediate: true })
  onScopeDispose(() => observer?.stop())
  async function set(next: PreferenceValue<K>): Promise<void> {
    value.value = next
    const access = library.access()
    const session = library.session
    if (access === null || session === null) return
    await writePreference(access, session, key, next)
  }
  return { value, set }
}
