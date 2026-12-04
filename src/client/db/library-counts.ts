import type { Dexie } from 'dexie'

import { libraryTables } from './records'

/** What LibraryGate shows when a library is complete (A3 PLAN.md §4.6). */
export interface LibraryCounts {
  readonly songs: number
  readonly drafts: number
  readonly setlists: number
}

export async function readLibraryCounts(db: Dexie): Promise<LibraryCounts> {
  const { songs, setlists } = libraryTables(db)
  const [songCount, drafts, setlistCount] = await Promise.all([
    songs.count(),
    songs.where('isDraft').equals(1).count(),
    setlists.count(),
  ])
  return { songs: songCount, drafts, setlists: setlistCount }
}

/** Edits waiting to sync; the switch dialog mentions them when there are any. */
export async function readOutboxCount(db: Dexie): Promise<number> {
  return libraryTables(db).outbox.count()
}
