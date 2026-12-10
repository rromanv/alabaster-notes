/**
 * Field limits on the wire (A3 PLAN.md §3.3, B2 PLAN.md §4.4). The Worker and the client read
 * the same numbers (MR PLAN-MIDREVIEW.md F30). Lengths are UTF-16 code units, as Zod counts them.
 */
export const LIMITS = {
  title: 300,
  alternateTitle: 300,
  notes: 60_000,
  sourceReference: 500,
  arrangementName: 120,
  setlistName: 120,
  setlistNotes: 10_000,
  entryNotes: 2_000,
  tag: 60,
  chartSource: 60_000,
} as const

/** Maximum entries allowed inside a ZIP bundle (1 manifest + up to 249 charts). */
export const MAX_ZIP_ENTRIES = 250
export const MAX_SETLIST_ENTRIES = MAX_ZIP_ENTRIES - 1

/**
 * Trims `text` to at most `max` UTF-16 code units without splitting a character: a trailing lone
 * high surrogate is dropped, so a name built from an emoji title still validates (MR F30).
 */
export function fitUtf16(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}
