import type { Dexie } from 'dexie'

import { libraryTables } from './records'

/** What LibraryGate shows when a library is complete (A3 PLAN.md §4.6). Tombstones don't count. */
export interface LibraryCounts {
  readonly songs: number
  readonly drafts: number
  readonly setlists: number
}

export async function readLibraryCounts(db: Dexie): Promise<LibraryCounts> {
  const { songs, setlists } = libraryTables(db)
  const live = (row: { readonly deletedAt: number | null }): boolean => row.deletedAt === null
  const [songCount, drafts, setlistCount] = await Promise.all([
    songs.filter(live).count(),
    songs.where('isDraft').equals(1).filter(live).count(),
    setlists.filter(live).count(),
  ])
  return { songs: songCount, drafts, setlists: setlistCount }
}

/** Edits waiting to sync; the switch dialog mentions them when there are any. */
export async function readOutboxCount(db: Dexie): Promise<number> {
  return libraryTables(db).outbox.count()
}
