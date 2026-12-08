import {
  analyzeChord,
  formatKey,
  scaleNotes,
  suggestChords,
  type ChordSuggestion,
  type MusicKey,
  type ParsedChart,
} from '@/music'

/**
 * The palette's lists and chord entry (B3 PLAN.md §6.1, EDT-09, MUS-04). Pure: suggestions come
 * from the key, entries are checked by the engine, and nothing here changes a chart.
 */
export type ChordEntry = { readonly ok: true; readonly inner: string } | { readonly ok: false }

/** A typed chord: anything the engine reads as a chord with a known quality, or `N.C.`. */
export function readChordEntry(text: string): ChordEntry {
  const trimmed = text.trim()
  if (trimmed === '' || /[[\]{}\r\n]/.test(trimmed)) return { ok: false }
  const analysis = analyzeChord(trimmed)
  return analysis.kind === 'chord' || analysis.kind === 'noChord'
    ? { ok: true, inner: trimmed }
    : { ok: false }
}

/** The key in effect at a source line: the last key change at or before it, else none. */
export function keyAt(parsed: ParsedChart, line: number | null): MusicKey | null {
  if (line === null) return parsed.metadata.key
  let key: MusicKey | null = null
  let seen = false
  for (const event of parsed.keyEvents) {
    if (event.line > line) break
    key = event.key
    seen = true
  }
  return seen ? key : (parsed.keyEvents[0]?.key ?? null)
}

export const SONG_CHORDS_SHOWN = 24

/** Distinct chords in the chart, in order of first use. */
export function chordsInSong(parsed: ParsedChart, max: number = SONG_CHORDS_SHOWN): string[] {
  const seen = new Set<string>()
  for (const line of parsed.chartLines) {
    if (line.kind !== 'lyrics') continue
    for (const token of line.tokens) {
      if (token.kind !== 'chord' || token.chord.kind !== 'chord') continue
      seen.add(token.chord.raw)
      if (seen.size >= max) return [...seen]
    }
  }
  return [...seen]
}

export interface PaletteLists {
  readonly key: MusicKey | null
  readonly keyName: string | null
  readonly scale: readonly string[]
  readonly triads: readonly ChordSuggestion[]
  readonly sevenths: readonly ChordSuggestion[]
}

export function paletteLists(key: MusicKey | null): PaletteLists {
  if (key === null) return { key, keyName: null, scale: [], triads: [], sevenths: [] }
  const { suggestions } = suggestChords(key)
  return {
    key,
    keyName: formatKey(key),
    scale: scaleNotes(key),
    triads: suggestions.filter((suggestion) => suggestion.kind === 'triad'),
    sevenths: suggestions.filter((suggestion) => suggestion.kind === 'seventh'),
  }
}
