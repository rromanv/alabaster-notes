import { shallowRef } from 'vue'

import type { LibrarySession } from '@/db/library/access'

import type { Sort } from './filters'

// The session object belongs to exactly one user/library pair and survives storage reconnects.
// Never put the search in a route, history state, preference or persistence-bound store.
interface PrivateSearch {
  readonly owner: LibrarySession
  readonly text: string
  readonly order: Sort
}

const applied = shallowRef<PrivateSearch | null>(null)
export const searchReset = shallowRef(0)

export function currentSearch(owner: LibrarySession | null): PrivateSearch | null {
  return applied.value?.owner === owner ? applied.value : null
}

export function applySearch(owner: LibrarySession, text: string, order: Sort): void {
  applied.value = text === '' ? null : { owner, text, order }
}

export function forgetSearch(): void {
  applied.value = null
  // Also invalidate a pending first keystroke, when there is no applied text yet.
  searchReset.value++
}
