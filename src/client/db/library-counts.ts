import type { Dexie } from 'dexie'

import { libraryTables } from './records'
import type { LibrarySession } from './library/access'
import { isReplica, replicaWork } from './library/commands'
import { ownershipTables, ownsDatabase, readIsolatedKeys, unsyncedWork } from './library/ownership'
import { readBootstrapRecord } from './library-status'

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
export async function readOutboxCount(db: Dexie, owner: LibrarySession): Promise<number | null> {
  if (!ownsDatabase(db, owner)) return null
  const { outbox, conflicts } = libraryTables(db)
  return db.transaction('r', ownershipTables(db), async (tx) => {
    const comparisons = await conflicts.where('status').equals('open').toArray()
    if (!isReplica(db) && (await outbox.count()) === 0 && comparisons.length === 0) return 0
    if ((await readBootstrapRecord(db, owner)) === null) return null
    const rows = await outbox.toArray()
    const isolated = await readIsolatedKeys(tx, owner, rows, comparisons)
    const { extra } = await replicaWork(db, owner, isolated, rows, comparisons)
    return unsyncedWork(rows, comparisons, isolated) + extra
  })
}
