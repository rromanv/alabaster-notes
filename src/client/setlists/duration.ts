import type { ResolvedSetlistEntry } from '@/db/library/live'
import { parseDurationSeconds, readHeader } from '@/music/light'

export interface SetlistDurationSummary {
  readonly totalSeconds: number
  readonly timedCount: number
  readonly totalCount: number
}

/** Extracts a valid duration in seconds from a resolved setlist entry, or `null`. */
export function entryDurationSeconds(item: ResolvedSetlistEntry): number | null {
  if (item.status === 'missing' || item.arrangement === null) return null
  return parseDurationSeconds(readHeader(item.arrangement.source).duration)
}

/**
 * Sums valid `{duration}` values across a setlist's entries. Compares `timedCount` against
 * `totalCount` (including missing entries) so partial totals are always labeled truthfully.
 */
export function summarizeSetlistDuration(
  entries: readonly ResolvedSetlistEntry[],
): SetlistDurationSummary {
  let totalSeconds = 0
  let timedCount = 0
  for (const item of entries) {
    const seconds = entryDurationSeconds(item)
    if (seconds !== null) {
      totalSeconds += seconds
      timedCount += 1
    }
  }
  return {
    totalSeconds,
    timedCount,
    totalCount: entries.length,
  }
}
