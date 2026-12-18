import { titleKey } from '@/bootstrap/project'
import type { ArrangementRecord, SongRecord, SongTagRecord, TagRecord } from '@/db/records'
import { readHeader } from '@/music/light'

export const MAX_ARTIST_LENGTH = 200

export interface CatalogAuditSnapshot {
  readonly songs: readonly SongRecord[]
  readonly arrangements: readonly ArrangementRecord[]
  readonly tags: readonly TagRecord[]
  readonly songTags: readonly SongTagRecord[]
}

export interface ArtistSpellingVariant {
  readonly spelling: string
  readonly songCount: number
  readonly arrangementCount: number
}

export interface ArtistSpellingGroup {
  readonly key: string
  readonly arrangementIds: readonly string[]
  readonly suggested: string
  readonly totalSongs: number
  readonly totalArrangements: number
  readonly variants: readonly ArtistSpellingVariant[]
}

export interface TagSpellingVariant {
  readonly tagId: string
  readonly label: string
  readonly songCount: number
}

export interface TagSpellingGroup {
  readonly key: string
  readonly suggested: string
  readonly totalSongs: number
  readonly tagIds: readonly string[]
  readonly variants: readonly TagSpellingVariant[]
}

export interface AuditSongRef {
  readonly id: string
  readonly title: string
  readonly isDraft: boolean
}

export interface CatalogAuditReport {
  readonly artistGroups: readonly ArtistSpellingGroup[]
  readonly tagGroups: readonly TagSpellingGroup[]
  readonly missingKey: readonly AuditSongRef[]
  readonly missingArtist: readonly AuditSongRef[]
}

export function spellingAuditKey(value: string): string {
  const key = titleKey(value)
  return key === '' ? value.trim().toLocaleLowerCase('en') : key
}

function isMixedCase(value: string): boolean {
  return /\p{Lu}/u.test(value) && /\p{Ll}/u.test(value)
}

function hasDiacritics(value: string): boolean {
  return /\p{M}/u.test(value.normalize('NFD'))
}

function compareSuggested(
  a: { readonly label: string; readonly count: number },
  b: { readonly label: string; readonly count: number },
): number {
  if (a.count !== b.count) return b.count - a.count
  const mixedDiff = Number(isMixedCase(b.label)) - Number(isMixedCase(a.label))
  if (mixedDiff !== 0) return mixedDiff
  const diacriticDiff = Number(hasDiacritics(b.label)) - Number(hasDiacritics(a.label))
  if (diacriticDiff !== 0) return diacriticDiff
  const tidyDiff = Number(!/\s{2,}/.test(b.label)) - Number(!/\s{2,}/.test(a.label))
  if (tidyDiff !== 0) return tidyDiff
  return a.label.localeCompare(b.label, 'en')
}

export function pickSuggestedSpelling(
  candidates: readonly { readonly label: string; readonly count: number }[],
): string {
  const sorted = [...candidates].sort(compareSuggested)
  return sorted[0]?.label ?? ''
}

export function auditCatalog(snapshot: CatalogAuditSnapshot): CatalogAuditReport {
  const liveSongs = snapshot.songs.filter((song) => song.deletedAt === null)
  const liveSongById = new Map<string, SongRecord>(liveSongs.map((song) => [song.id, song]))

  const liveArrangementsBySong = new Map<string, ArrangementRecord[]>()
  for (const arrangement of snapshot.arrangements) {
    if (arrangement.deletedAt !== null || !liveSongById.has(arrangement.songId)) continue
    const list = liveArrangementsBySong.get(arrangement.songId)
    if (list === undefined) liveArrangementsBySong.set(arrangement.songId, [arrangement])
    else list.push(arrangement)
  }

  const artistBuckets = new Map<
    string,
    Map<string, { readonly songs: Set<string>; readonly arrangements: Set<string> }>
  >()
  const missingKey: AuditSongRef[] = []
  const missingArtist: AuditSongRef[] = []

  for (const song of liveSongs) {
    const arrangements = liveArrangementsBySong.get(song.id) ?? []
    let hasKey = false
    let hasArtist = false

    for (const arrangement of arrangements) {
      const header = readHeader(arrangement.source)
      if (header.key !== null) hasKey = true
      if (header.artists.length > 0) hasArtist = true
      for (const rawArtist of header.artists) {
        const spelling = rawArtist.trim()
        if (spelling === '') continue
        const key = spellingAuditKey(spelling)
        let variants = artistBuckets.get(key)
        if (variants === undefined) {
          variants = new Map()
          artistBuckets.set(key, variants)
        }
        let stats = variants.get(spelling)
        if (stats === undefined) {
          stats = { songs: new Set<string>(), arrangements: new Set<string>() }
          variants.set(spelling, stats)
        }
        stats.songs.add(song.id)
        stats.arrangements.add(arrangement.id)
      }
    }

    if (song.isArchived === 0) {
      if (!hasKey) {
        missingKey.push({ id: song.id, title: song.title, isDraft: song.isDraft === 1 })
      }
      if (!hasArtist) {
        missingArtist.push({ id: song.id, title: song.title, isDraft: song.isDraft === 1 })
      }
    }
  }

  const artistGroups: ArtistSpellingGroup[] = []
  for (const [key, variantMap] of artistBuckets) {
    if (variantMap.size < 2) continue
    const groupSongs = new Set<string>()
    const groupArrangements = new Set<string>()
    const variants: ArtistSpellingVariant[] = []

    for (const [spelling, stats] of variantMap) {
      for (const id of stats.songs) groupSongs.add(id)
      for (const id of stats.arrangements) groupArrangements.add(id)
      variants.push({
        spelling,
        songCount: stats.songs.size,
        arrangementCount: stats.arrangements.size,
      })
    }

    variants.sort((a, b) =>
      compareSuggested(
        { label: a.spelling, count: a.songCount },
        { label: b.spelling, count: b.songCount },
      ),
    )

    artistGroups.push({
      key,
      arrangementIds: [...groupArrangements],
      suggested: pickSuggestedSpelling(
        variants.map((variant) => ({ label: variant.spelling, count: variant.songCount })),
      ),
      totalSongs: groupSongs.size,
      totalArrangements: groupArrangements.size,
      variants,
    })
  }

  artistGroups.sort((a, b) => {
    if (a.totalSongs !== b.totalSongs) return b.totalSongs - a.totalSongs
    return a.suggested.localeCompare(b.suggested, 'en')
  })

  const liveTags = snapshot.tags.filter((tag) => tag.deletedAt === null)
  const songIdsByTag = new Map<string, Set<string>>()
  for (const link of snapshot.songTags) {
    if (link.deletedAt !== null || !liveSongById.has(link.songId)) continue
    let set = songIdsByTag.get(link.tagId)
    if (set === undefined) {
      set = new Set<string>()
      songIdsByTag.set(link.tagId, set)
    }
    set.add(link.songId)
  }

  const tagBuckets = new Map<string, TagRecord[]>()
  for (const tag of liveTags) {
    const key = spellingAuditKey(tag.label)
    const list = tagBuckets.get(key)
    if (list === undefined) tagBuckets.set(key, [tag])
    else list.push(tag)
  }

  const tagGroups: TagSpellingGroup[] = []
  for (const [key, tags] of tagBuckets) {
    if (tags.length < 2) continue
    const groupSongs = new Set<string>()
    const variants: TagSpellingVariant[] = tags.map((tag) => {
      const songs = songIdsByTag.get(tag.id)
      if (songs !== undefined) {
        for (const id of songs) groupSongs.add(id)
      }
      return {
        tagId: tag.id,
        label: tag.label,
        songCount: songs?.size ?? 0,
      }
    })

    variants.sort((a, b) => {
      const cmp = compareSuggested(
        { label: a.label, count: a.songCount },
        { label: b.label, count: b.songCount },
      )
      return cmp !== 0 ? cmp : a.tagId.localeCompare(b.tagId)
    })

    tagGroups.push({
      key,
      suggested: pickSuggestedSpelling(
        variants.map((variant) => ({ label: variant.label, count: variant.songCount })),
      ),
      totalSongs: groupSongs.size,
      tagIds: variants.map((variant) => variant.tagId),
      variants,
    })
  }

  tagGroups.sort((a, b) => {
    if (a.totalSongs !== b.totalSongs) return b.totalSongs - a.totalSongs
    return a.suggested.localeCompare(b.suggested, 'en')
  })

  missingKey.sort((a, b) => a.title.localeCompare(b.title, 'en'))
  missingArtist.sort((a, b) => a.title.localeCompare(b.title, 'en'))

  return { artistGroups, tagGroups, missingKey, missingArtist }
}
