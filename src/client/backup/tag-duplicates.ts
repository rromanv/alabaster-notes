import { foldKey } from '@/bootstrap/project'

export type TagDuplicate = 'duplicateTags' | 'duplicateTagLinks'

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
