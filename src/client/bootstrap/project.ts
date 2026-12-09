import type { SnapshotItem } from '../../shared/api/snapshot'
import type { EntityBody } from '../../shared/entities'
import type { BootstrapRecords } from '@/db/bootstrap-commit'
import type { Flag } from '@/db/records'

/**
 * Wire items → A1's local records (A3 PLAN.md §4.4). Bodies are kept whole (unknown fields too);
 * only envelope fields and derived index fields are added. Original text never changes.
 */
export type ValidatedItem = {
  [T in SnapshotItem['type']]: Omit<SnapshotItem, 'type' | 'data'> & {
    readonly type: T
    readonly body: EntityBody<T>
  }
}[SnapshotItem['type']]

/** Sort and match key: NFD, combining marks removed, lowercased; the text itself is untouched. */
export function foldKey(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en')
}

/** Title match key: folded, punctuation removed, spaces collapsed. */
export function titleKey(title: string): string {
  return foldKey(title.normalize('NFC'))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const flag = (value: boolean): Flag => (value ? 1 : 0)

export function emptyRecords(): {
  -readonly [K in keyof BootstrapRecords]: BootstrapRecords[K][number][]
} {
  return { songs: [], arrangements: [], setlists: [], setlistEntries: [], tags: [], songTags: [] }
}

export function projectItems(items: readonly ValidatedItem[], libraryId: string): BootstrapRecords {
  const records = emptyRecords()
  for (const item of items) {
    const base = {
      id: item.id,
      libraryId,
      revision: item.revision,
      updatedAt: item.updatedAt,
      deletedAt: null,
    }
    switch (item.type) {
      case 'song':
        records.songs.push({
          ...item.body,
          ...base,
          titleSort: foldKey(item.body.title),
          isFavorite: flag(item.body.isFavorite),
          isDraft: flag(item.body.isDraft),
          isArchived: flag(item.body.isArchived),
        })
        break
      case 'arrangement':
        records.arrangements.push({ ...item.body, ...base })
        break
      case 'setlist':
        records.setlists.push({ ...item.body, ...base })
        break
      case 'setlistEntry':
        records.setlistEntries.push({ ...item.body, ...base })
        break
      case 'tag':
        records.tags.push({ ...item.body, ...base, normalizedLabel: foldKey(item.body.label) })
        break
      case 'songTag':
        records.songTags.push({ ...item.body, ...base })
        break
    }
  }
  return records
}
