import type { ResolvedSetlistEntry, SetlistDetail } from '@/db/library/live'

import { entryDurationSeconds } from './duration'

export function summarizeReadiness(entries: readonly ResolvedSetlistEntry[]) {
  let missing = 0
  let archived = 0
  let unknown = 0
  let totalSeconds = 0
  const issues: { item: ResolvedSetlistEntry; number: number; untimed: boolean }[] = []
  for (const [index, item] of entries.entries()) {
    if (item.status === 'missing') missing++
    if (item.status === 'archived') archived++
    const duration = entryDurationSeconds(item)
    if (duration === null) unknown++
    else totalSeconds += duration
    if (item.status !== 'ok' || duration === null) {
      issues.push({ item, number: index + 1, untimed: duration === null })
    }
  }
  return {
    totalCount: entries.length,
    usable: entries.length - missing,
    missing,
    archived,
    totalSeconds,
    timedCount: entries.length - unknown,
    unknown,
    issues,
  }
}

export function canQuickStart(detail: SetlistDetail): boolean {
  return (
    detail.setlist !== null &&
    detail.entries.length > 0 &&
    detail.entries.every((item) => item.status === 'ok')
  )
}

/** Notes and overrides can change while leaving; a different running order or selection cannot. */
export function sameSelection(
  reviewed: readonly ResolvedSetlistEntry[],
  current: readonly ResolvedSetlistEntry[],
  target: string | null,
): boolean {
  return (
    reviewed.length === current.length &&
    current.some(
      ({ entry, status }) => status !== 'missing' && (target === null || entry.id === target),
    ) &&
    current.every(({ entry, status }, index) => {
      const before = reviewed[index]
      return (
        before?.entry.id === entry.id &&
        before.entry.arrangementId === entry.arrangementId &&
        before.status === status
      )
    })
  )
}
