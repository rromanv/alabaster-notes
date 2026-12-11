import type { QualityFamily } from '../../types'

/**
 * Original standard-tuning 4-string bass chord-tone collection (E1-A1-D2-G2).
 * Frets run string 4 (E) -> string 1 (G); -1 is muted. Every shape places the chord's bass note
 * (`sounding.bass ?? sounding.root`) on the lowest sounding string and is verified by an
 * independent MIDI/pitch-class oracle in tests/unit/music/e5-ukulele-bass.test.ts.
 */
export type BassFrets = readonly [number, number, number, number]

export interface BassFixedShape {
  readonly root: string
  readonly family: QualityFamily
  readonly bass?: string
  readonly frets: BassFrets
}

export interface BassMovableTemplate {
  readonly family: QualityFamily
  /** String carrying the root: 0 (E) or 1 (A). */
  readonly rootString: 0 | 1
  /** Frets relative to the root fret; `-99` marks a muted string. */
  readonly offsets: BassFrets
}

export interface BassSlashTemplate {
  readonly family: QualityFamily
  /** Semitone interval from root to slash bass (e.g., 4 for maj/3, 2 for maj/2). */
  readonly bassInterval: number
  /** String carrying the slash bass: 0 (E) or 1 (A). */
  readonly bassString: 0 | 1
  /** Frets relative to the bass fret; `-99` marks a muted string. */
  readonly offsets: BassFrets
}

/** Open-string MIDI numbers for standard 4-string bass tuning: E1, A1, D2, G2. */
export const BASS_STANDARD_TUNING = [28, 33, 38, 43] as const

const X = -1
const M = -99

export const BASS_OPEN_SHAPES: readonly BassFixedShape[] = [
  { root: 'E', family: 'maj', frets: [0, 2, 2, 1] },
  { root: 'E', family: 'm', frets: [0, 2, 2, 0] },
  { root: 'E', family: '7', frets: [0, 2, 0, 1] },
  { root: 'E', family: 'm7', frets: [0, 2, 0, 0] },
  { root: 'E', family: 'maj7', frets: [0, 2, 1, 1] },
  { root: 'E', family: 'sus4', frets: [0, 2, 2, 2] },
  { root: 'E', family: '5', frets: [0, 2, 2, X] },
  { root: 'E', family: '6', frets: [0, 4, 2, 1] },
  { root: 'E', family: 'm6', frets: [0, 4, 2, 0] },
  { root: 'E', family: 'add9', frets: [0, 2, 4, 1] },
  { root: 'G', family: 'maj', frets: [3, 2, 0, 0] },
  { root: 'G', family: '7', frets: [3, 2, 3, 0] },
  { root: 'G', family: 'maj7', frets: [3, 2, 4, 0] },
  { root: 'A', family: 'maj', frets: [5, 4, 2, 2] },
  { root: 'A', family: 'm', frets: [5, 3, 2, 2] },
  { root: 'A', family: '7', frets: [5, 4, 5, 2] },
  { root: 'A', family: 'm7', frets: [5, 3, 5, 2] },
  { root: 'A', family: '5', frets: [X, 0, 2, 2] },
  { root: 'A', family: '7sus4', frets: [X, 0, 0, 0] },
  { root: 'C', family: 'maj', frets: [X, 3, 2, 0] },
  { root: 'C', family: 'm', frets: [X, 3, 1, 0] },
  { root: 'C', family: '7', frets: [X, 3, 2, 3] },
  { root: 'C', family: 'maj7', frets: [X, 3, 2, 4] },
  { root: 'C', family: 'sus4', frets: [X, 3, 3, 0] },
  { root: 'D', family: 'maj', frets: [X, 5, 4, 2] },
  { root: 'D', family: 'm', frets: [X, 5, 3, 2] },
]

export const BASS_SLASH_SHAPES: readonly BassFixedShape[] = [
  { root: 'G', family: 'maj', bass: 'B', frets: [X, 2, 0, 0] },
  { root: 'G', family: 'maj', bass: 'D', frets: [X, 5, 5, 4] },
  { root: 'D', family: 'maj', bass: 'F#', frets: [2, 0, 0, 2] },
  { root: 'D', family: 'maj', bass: 'A', frets: [5, 5, 4, 2] },
  { root: 'C', family: 'maj', bass: 'E', frets: [0, 3, 2, 0] },
  { root: 'C', family: 'maj', bass: 'G', frets: [3, 3, 2, 0] },
  { root: 'A', family: 'maj', bass: 'C#', frets: [X, 4, 2, 2] },
  { root: 'A', family: 'm', bass: 'G', frets: [3, 3, 2, 2] },
  { root: 'F', family: 'maj', bass: 'C', frets: [X, 3, 3, 2] },
  { root: 'F', family: 'maj', bass: 'G', frets: [3, 3, 3, 2] },
]

export const BASS_SLASH_TEMPLATES: readonly BassSlashTemplate[] = [
  // maj/3 (e.g., C/E, D/F#, G/B)
  { family: 'maj', bassInterval: 4, bassString: 0, offsets: [0, 3, 2, 0] },
  // maj/5 (e.g., F/C, C/G, D/A)
  { family: 'maj', bassInterval: 7, bassString: 1, offsets: [M, 0, 0, -1] },
  { family: 'maj', bassInterval: 7, bassString: 0, offsets: [0, 4, 2, 2] },
  // maj/2 (common worship slash chords: F/G, Bb/C, C/D)
  { family: 'maj', bassInterval: 2, bassString: 0, offsets: [0, 0, 0, -1] },
  // maj/b7 (e.g., D/C, G/F)
  { family: 'maj', bassInterval: 10, bassString: 0, offsets: [0, 4, 4, 3] },
  // maj/7 (e.g., G/F#, C/B)
  { family: 'maj', bassInterval: 11, bassString: 0, offsets: [0, 3, 3, 2] },
  // m/b3 (e.g., Am/C, Em/G)
  { family: 'm', bassInterval: 3, bassString: 1, offsets: [M, 0, -1, -1] },
  { family: 'm', bassInterval: 3, bassString: 0, offsets: [0, 4, 2, 1] },
  // m/5 (e.g., Am/E, Fm/C)
  { family: 'm', bassInterval: 7, bassString: 1, offsets: [M, 0, 0, -2] },
  { family: 'm', bassInterval: 7, bassString: 0, offsets: [0, 3, 2, 2] },
  // m/b7 (e.g., Am/G, Em/D, F#m/E)
  { family: 'm', bassInterval: 10, bassString: 0, offsets: [0, 0, -1, -1] },
  { family: 'm', bassInterval: 10, bassString: 0, offsets: [0, 0, 4, 2] },
]

export const BASS_MOVABLE_TEMPLATES: readonly BassMovableTemplate[] = [
  // E-string root templates (cover all 12 roots within fret <= 15, span <= 4)
  { family: 'maj', rootString: 0, offsets: [0, 2, 2, 1] },
  { family: 'm', rootString: 0, offsets: [0, 2, 2, 0] },
  { family: '5', rootString: 0, offsets: [0, 2, 2, M] },
  { family: 'sus2', rootString: 0, offsets: [0, 2, 2, -1] },
  { family: 'sus2', rootString: 0, offsets: [0, 2, 4, M] },
  { family: 'sus4', rootString: 0, offsets: [0, 2, 2, 2] },
  { family: '7', rootString: 0, offsets: [0, 2, 0, 1] },
  { family: 'maj7', rootString: 0, offsets: [0, 2, 1, 1] },
  { family: 'm7', rootString: 0, offsets: [0, 2, 0, 0] },
  { family: '7sus4', rootString: 0, offsets: [0, 2, 0, 2] },
  { family: '6', rootString: 0, offsets: [0, 2, -1, 1] },
  { family: 'm6', rootString: 0, offsets: [0, 2, -1, 0] },
  { family: 'add9', rootString: 0, offsets: [0, -1, 2, -1] },
  { family: 'add9', rootString: 0, offsets: [0, 2, 4, 1] },
  { family: '9', rootString: 0, offsets: [0, -1, 0, -1] },
  { family: 'm7b5', rootString: 0, offsets: [0, 1, 0, 0] },
  { family: 'dim', rootString: 0, offsets: [0, 1, 2, 0] },
  { family: 'dim7', rootString: 0, offsets: [0, 1, -1, 0] },
  { family: 'aug', rootString: 0, offsets: [0, 3, 2, 1] },
  // A-string root templates (lower neck positions for A..Eb roots)
  { family: 'maj', rootString: 1, offsets: [M, 0, -1, -3] },
  { family: 'm', rootString: 1, offsets: [M, 0, -2, -3] },
  { family: '5', rootString: 1, offsets: [M, 0, 2, 2] },
  { family: 'sus2', rootString: 1, offsets: [M, 0, 2, 4] },
  { family: 'sus4', rootString: 1, offsets: [M, 0, 0, -3] },
  { family: '7', rootString: 1, offsets: [M, 0, -1, 0] },
  { family: 'maj7', rootString: 1, offsets: [M, 0, -1, 1] },
  { family: 'm7', rootString: 1, offsets: [M, 0, -2, 0] },
  { family: '7sus4', rootString: 1, offsets: [M, 0, 0, 0] },
  { family: '6', rootString: 1, offsets: [M, 0, -1, -1] },
  { family: 'm6', rootString: 1, offsets: [M, 0, -2, -1] },
]
