import { readSetlistDetail, type SetlistDetail } from '@/db/library/live'
import type { WriteDeps } from '@/db/library/operations'
import { checkIdentity } from '@/db/library/writes'
import { libraryTables } from '@/db/records'

/** Capture before the notes hold. A reconnect can replace the DB without replacing the owner. */
export function prepareStartCheck(owner: () => WriteDeps | null, setlistId: string) {
  const deps = owner()
  const handle = deps?.access.library()
  const db = handle?.db
  return async (): Promise<SetlistDetail | null> => {
    if (!deps || !handle || !db) return null
    const current = () =>
      owner()?.session === deps.session &&
      deps.access.library() === handle &&
      handle.db === db &&
      handle.state === 'open'
    try {
      // Resolve the same lazy module as the router before the final local snapshot.
      await import('@/views/PerformanceView.vue')
      if (!current() || (await checkIdentity(deps.access, deps.session)) !== db) return null
      const tables = libraryTables(db)
      const detail = await db.transaction(
        'r',
        [tables.setlists, tables.setlistEntries, tables.arrangements, tables.songs],
        () => readSetlistDetail(setlistId)(db),
      )
      return current() ? detail : null
    } catch {
      return null
    }
  }
}
