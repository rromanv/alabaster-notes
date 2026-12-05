import { watch } from 'vue'

import type { LibrarySession } from '@/db/library/access'
import type { WriteDeps } from '@/db/library/operations'
import { useLibraryStore } from '@/stores/library'

/**
 * Binds a screen's writes to the songbook it was opened in (B2 PLAN.md §4.1, AUTH-10). The first
 * open session is the owner; after a switch, `deps()` returns null and nothing is written.
 */
export function useOwnerSession(): { deps: () => WriteDeps | null } {
  const library = useLibraryStore()
  let owner: LibrarySession | null = library.session
  watch(
    () => library.session,
    (session) => {
      owner ??= session
    },
  )
  return {
    deps: () => library.writeDepsFor(owner),
  }
}
