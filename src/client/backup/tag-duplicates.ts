import { foldKey } from '@/bootstrap/project'
import type { OutstandingTagDeletes } from '@/db/library/live'
import type { SongTagRecord, TagRecord } from '@/db/records'

import type { PlannedSongTagWrite, PlannedTagWrite } from './plan'

export type TagDuplicate = 'duplicateTags' | 'duplicateTagLinks'

// A peer may already be removing an incoming ID we have never seen. A fresh
// copy of a locally tombstoned ID cannot be the target of that peer's delete.
export function displacedTagLabel(
  liveTags: Iterable<TagRecord>,
  writes: readonly PlannedTagWrite[],
  allTags: ReadonlyMap<string, TagRecord>,
): string | null {
  const owners = new Map<string, TagRecord>()
  for (const tag of liveTags) owners.set(foldKey(tag.label), tag)
  for (const write of writes) {
    const owner = owners.get(foldKey(write.label))
    if (!owner || owner.id === write.id) continue
    if (write.kind !== 'create' || !write.tombstoneId || allTags.has(write.id)) return owner.label
    const source = allTags.get(write.tombstoneId)
    if (!source || source.deletedAt === null || source.libraryId !== owner.libraryId)
      return owner.label
  }
  return null
}

export interface PendingDeletion {
  readonly type: 'tag' | 'songTag'
  readonly label: string
}

// A fresh copy can coexist with its own source's delete, but not a delete of
// another identity for that name or pair. A null owner means multiple IDs.
function reserveDelete(owners: Map<string, string | null>, key: string, id: string): void {
  owners.set(key, owners.has(key) ? null : id)
}

// Deletes have no bodies: join to the owned records, including tombstones,
// then check the final mapped writes, not just the IDs inside the ZIP.
export function findPendingDeletion(
  deletes: OutstandingTagDeletes,
  tags: ReadonlyMap<string, TagRecord>,
  links: ReadonlyMap<string, SongTagRecord>,
  tagWrites: readonly PlannedTagWrite[],
  linkWrites: readonly PlannedSongTagWrite[],
): PendingDeletion | null {
  if (deletes.tags.size && tagWrites.length) {
    const names = new Map<string, string | null>()
    for (const id of deletes.tags) {
      const tag = tags.get(id)
      if (tag?.libraryId === deletes.libraryId) reserveDelete(names, foldKey(tag.label), id)
    }
    for (const write of tagWrites) {
      if (deletes.tags.has(write.id)) return { type: 'tag', label: write.label }
      const owner = names.get(foldKey(write.label))
      if (owner === undefined || owner === write.tombstoneId) continue
      const label = owner === null ? write.label : (tags.get(owner)?.label ?? write.label)
      return { type: 'tag', label }
    }
  }
  if (deletes.songTags.size && linkWrites.length) {
    const pairs = new Map<string, string | null>()
    const equivalents = new Map<string, string | null>()
    for (const id of deletes.songTags) {
      const link = links.get(id)
      if (link?.libraryId !== deletes.libraryId) continue
      reserveDelete(pairs, `${link.songId}:${link.tagId}`, id)
      const tag = tags.get(link.tagId)
      if (tag?.libraryId === deletes.libraryId)
        reserveDelete(equivalents, `${link.songId}:${foldKey(tag.label)}`, id)
    }
    const projected = new Map(tagWrites.map((tag) => [tag.id, tag.label]))
    for (const write of linkWrites) {
      const owner = pairs.get(`${write.songId}:${write.tagId}`)
      const tag = tags.get(write.tagId)
      const label =
        projected.get(write.tagId) ?? (tag?.libraryId === deletes.libraryId ? tag.label : undefined)
      if (label === undefined) continue
      const equivalent = equivalents.get(`${write.songId}:${foldKey(label)}`)
      if (
        deletes.songTags.has(write.id) ||
        (owner !== undefined && owner !== write.tombstoneId) ||
        (equivalent !== undefined && equivalent !== write.tombstoneId)
      )
        return { type: 'songTag', label }
    }
  }
  return null
}

// Legacy writes lack the preimage kept by replica intents. A queued rename
// cannot safely be coalesced into a delete, regardless of its current label.
export function unsettledRestore(
  work: OutstandingTagDeletes,
  removed: readonly { id: string }[],
  tags: readonly PlannedTagWrite[],
  links: readonly PlannedSongTagWrite[],
): boolean {
  return (
    removed.some((tag) => work.renames.has(tag.id)) ||
    (work.awaitingPull && (tags.length > 0 || links.length > 0 || removed.length > 0))
  )
}

// Replace must not choose a different survivor from offline catalog cleanup.
// As in a full export, only links with two live parents represent associations.
export function findTagDuplicate(
  tags: Iterable<{ readonly label: string }>,
  links: Iterable<{ readonly songId: string; readonly tagId: string }>,
  parents?: {
    readonly songs: { has(id: string): boolean }
    readonly tags: { has(id: string): boolean }
  },
): TagDuplicate | null {
  const names = new Set<string>()
  for (const tag of tags) {
    const name = foldKey(tag.label)
    if (names.has(name)) return 'duplicateTags'
    names.add(name)
  }
  const pairs = new Set<string>()
  for (const { songId, tagId } of links) {
    if (parents && (!parents.songs.has(songId) || !parents.tags.has(tagId))) continue
    const pair = `${songId}:${tagId}`
    if (pairs.has(pair)) return 'duplicateTagLinks'
    pairs.add(pair)
  }
  return null
}
