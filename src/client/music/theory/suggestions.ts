import * as Key from '@tonaljs/key'

import type { MusicKey } from '../types'
import { scaleOf } from './keys'

export interface ChordSuggestion {
  /** Scale degree, 1–7. */
  readonly degree: number
  readonly symbol: string
  readonly kind: 'triad' | 'seventh'
  readonly source: 'diatonic' | 'harmonicMinor'
}

export type SuggestionResult =
  | { readonly suggestions: readonly ChordSuggestion[]; readonly reason: null }
  | { readonly suggestions: readonly []; readonly reason: 'noKey' }

/** The key's scale, spelled (MUS-04). Minor keys give the natural minor scale. */
export function scaleNotes(key: MusicKey): readonly string[] {
  return scaleOf(key).slice(0, 7)
}

function diatonic(triads: readonly string[], sevenths: readonly string[]): ChordSuggestion[] {
  return [
    ...triads.map((symbol, i) => ({
      degree: i + 1,
      symbol,
      kind: 'triad' as const,
      source: 'diatonic' as const,
    })),
    ...sevenths.map((symbol, i) => ({
      degree: i + 1,
      symbol,
      kind: 'seventh' as const,
      source: 'diatonic' as const,
    })),
  ]
}

/**
 * Key-aware chord suggestions (PLAN.md §4.5): diatonic triads and sevenths; minor keys add the
 * harmonic-minor V and V7. Pure: nothing changes until a caller applies one.
 */
export function suggestChords(key: MusicKey | null): SuggestionResult {
  if (key === null) return { suggestions: [], reason: 'noKey' }
  if (key.mode === 'major') {
    const major = Key.majorKey(key.tonic)
    return { suggestions: diatonic(major.triads, major.chords), reason: null }
  }
  const minor = Key.minorKey(key.tonic)
  const dominant: ChordSuggestion[] = [
    { degree: 5, symbol: minor.harmonic.triads[4] ?? '', kind: 'triad', source: 'harmonicMinor' },
    { degree: 5, symbol: minor.harmonic.chords[4] ?? '', kind: 'seventh', source: 'harmonicMinor' },
  ]
  return {
    suggestions: [...diatonic(minor.natural.triads, minor.natural.chords), ...dominant],
    reason: null,
  }
}
