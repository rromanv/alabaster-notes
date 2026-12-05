// Dexie's liveQuery looks for a global indexedDB (browsers always have one); the libraries under
// test still use their own factories through the app's guarded opener.
import 'fake-indexeddb/auto'

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, type Router } from 'vue-router'

import { createAppRouter } from '@/router'
import { useAccountStore, type AccountStore } from '@/stores/account'
import { useLibraryStore, type LibraryStore } from '@/stores/library'
import { useReadinessStore, type ReadinessStore } from '@/stores/readiness'

import type { SnapshotItem } from '../../src/shared/api/snapshot'
import { ALICE } from '../support/fake-api'
import { enrolledLibrary, type EnrolledLibrary } from '../support/library-session'
import { fakeServices } from './mount'

/**
 * B2 screens against a real enrolled library in fake IndexedDB (B2 PLAN.md §11): the app's own
 * router, stores and storage code, with the readiness signals set to "songbook complete".
 */
export interface LibraryApp {
  readonly wrapper: VueWrapper
  readonly router: Router
  readonly library: LibraryStore
  readonly account: AccountStore
  readonly readiness: ReadinessStore
  readonly enrolled: EnrolledLibrary
  /** Waits for live queries, the index build and renders to settle. */
  settle(): Promise<void>
  close(): void
}

export function song(i: number, body: Record<string, unknown> = {}): SnapshotItem {
  return {
    type: 'song',
    id: `50000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 1000 + i,
    data: JSON.stringify({
      title: `Song ${i}`,
      language: 'en',
      isFavorite: false,
      isDraft: false,
      isArchived: false,
      ...body,
    }),
  }
}

export function chart(
  i: number,
  songIndex: number,
  source: string,
  name = 'Original',
): SnapshotItem {
  return {
    type: 'arrangement',
    id: `60000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 2000 + i,
    data: JSON.stringify({
      songId: `50000000-0000-4000-8000-${songIndex.toString(16).padStart(12, '0')}`,
      name,
      source,
    }),
  }
}

export const songId = (i: number): string =>
  `50000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`

export async function libraryApp(
  items: readonly SnapshotItem[],
  path = '/library',
): Promise<LibraryApp> {
  const enrolled = await enrolledLibrary(items)
  const { access } = await enrolled.connection()
  const pinia = createPinia()
  setActivePinia(pinia)
  const readiness = useReadinessStore(pinia)
  readiness.connect(fakeServices())
  readiness.database = 'open'
  readiness.library = 'complete'
  readiness.online = true
  const account = useAccountStore(pinia)
  account.profile = { userId: ALICE.id, email: ALICE.email, libraryId: ALICE.library }
  account.session = 'signed-in'
  const library = useLibraryStore(pinia)
  library.connect(access)
  const router = createAppRouter(createMemoryHistory())
  await router.push(path)
  await router.isReady()
  const wrapper = mount(
    { template: '<RouterView />' },
    { attachTo: document.body, global: { plugins: [pinia, router] } },
  )
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 8; round += 1) {
      await flushPromises()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  await settle()
  return {
    wrapper,
    router,
    library,
    account,
    readiness,
    enrolled,
    settle,
    close() {
      wrapper.unmount()
      library.stop()
      enrolled.close()
    },
  }
}
