import { foldKey } from '@/bootstrap/project'
import type { TagRecord } from '@/db/records'

import type { PlannedTagWrite } from './plan'

export type TagDuplicate = 'duplicateTags' | 'duplicateTagLinks'

// A peer may already be removing an incoming ID we have never seen. A fresh
// copy of a locally tombstoned ID cannot be the target of that peer's delete.
export function displacesTagIdentity(
  liveTags: Iterable<TagRecord>,
  writes: readonly PlannedTagWrite[],
  allTags: ReadonlyMap<string, TagRecord>,
): boolean {
  const owners = new Map<string, TagRecord>()
  for (const tag of liveTags) owners.set(foldKey(tag.label), tag)
  return writes.some((write) => {
    const owner = owners.get(foldKey(write.label))
    if (!owner || owner.id === write.id) return false
    if (write.kind !== 'create' || !write.tombstoneId || allTags.has(write.id)) return true
    const source = allTags.get(write.tombstoneId)
    return !source || source.deletedAt === null || source.libraryId !== owner.libraryId
  })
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
