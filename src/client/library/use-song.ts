import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'

import { observe, readSongDetail, type Observer, type SongDetail } from '@/db/library/live'
import { forgetMissingResult } from '@/router'
import { useLibraryStore } from '@/stores/library'

/**
 * One song, its arrangements and tags, kept live (B2 PLAN.md §4.5). `undefined` until first read;
 * a song that was never there or was deleted reads `song: null`.
 */
export function useSongDetail(songId: Ref<string>): Ref<SongDetail | undefined> {
  const library = useLibraryStore()
  const detail = shallowRef<SongDetail | undefined>(undefined)
  let observer: Observer | null = null
  const start = (): void => {
    observer?.stop()
    observer = null
    detail.value = undefined
    const access = library.access()
    if (access === null || library.session === null) return
    const id = songId.value
    observer = observe(
      () => access.library(),
      readSongDetail(id, library.session),
      (value) => {
        // Only a completed read confirms deletion, including while editing or printing.
        if (value.song === null) forgetMissingResult(id)
        detail.value = value
      },
      () => access.library()?.markUnavailable(),
    )
  }
  watch([songId, () => library.session], start, { immediate: true })
  onScopeDispose(() => observer?.stop())
  return detail
}
