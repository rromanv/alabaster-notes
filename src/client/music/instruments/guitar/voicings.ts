import type { QualityFamily } from '../../types'

/**
 * An original guitar voicing collection for standard tuning (PLAN.md §7.2, owner assumption A3).
 * Fingerings are standard facts; none is copied from a dataset. Frets run low E → high e; -1 is
 * a muted string. tests/unit/music/guitar.test.ts checks every entry against an independent
 * pitch oracle, so a wrong shape fails the build rather than reaching a musician.
 */

export type Frets = readonly [number, number, number, number, number, number]

export interface FixedShape {
  readonly root: string
  readonly family: QualityFamily
  /** Slash bass, for explicit slash shapes only. */
  readonly bass?: string
  readonly frets: Frets
}

export interface MovableTemplate {
  readonly family: QualityFamily
  /** String the root sits on: 6 (low E) or 5 (A). */
  readonly rootString: 6 | 5
  /** Frets relative to the root fret; -99 marks a muted string. */
  readonly offsets: Frets
}

const X = -1

export const OPEN_SHAPES: readonly FixedShape[] = [
  { root: 'C', family: 'maj', frets: [X, 3, 2, 0, 1, 0] },
  { root: 'C', family: '7', frets: [X, 3, 2, 3, 1, 0] },
  { root: 'C', family: 'maj7', frets: [X, 3, 2, 0, 0, 0] },
  { root: 'C', family: 'add9', frets: [X, 3, 2, 0, 3, 0] },
  { root: 'D', family: 'maj', frets: [X, X, 0, 2, 3, 2] },
  { root: 'D', family: '7', frets: [X, X, 0, 2, 1, 2] },
  { root: 'D', family: 'maj7', frets: [X, X, 0, 2, 2, 2] },
  { root: 'D', family: 'm', frets: [X, X, 0, 2, 3, 1] },
  { root: 'D', family: 'm7', frets: [X, X, 0, 2, 1, 1] },
  { root: 'D', family: 'sus2', frets: [X, X, 0, 2, 3, 0] },
  { root: 'D', family: 'sus4', frets: [X, X, 0, 2, 3, 3] },
  { root: 'E', family: 'maj', frets: [0, 2, 2, 1, 0, 0] },
  { root: 'E', family: '7', frets: [0, 2, 0, 1, 0, 0] },
  { root: 'E', family: 'maj7', frets: [0, 2, 1, 1, 0, 0] },
  { root: 'E', family: 'm', frets: [0, 2, 2, 0, 0, 0] },
  { root: 'E', family: 'm7', frets: [0, 2, 0, 0, 0, 0] },
  { root: 'E', family: 'sus4', frets: [0, 2, 2, 2, 0, 0] },
  { root: 'E', family: '5', frets: [0, 2, 2, X, X, X] },
  { root: 'F', family: 'maj7', frets: [X, X, 3, 2, 1, 0] },
  { root: 'G', family: 'maj', frets: [3, 2, 0, 0, 0, 3] },
  { root: 'G', family: '7', frets: [3, 2, 0, 0, 0, 1] },
  { root: 'G', family: 'maj7', frets: [3, 2, 0, 0, 0, 2] },
  { root: 'A', family: 'maj', frets: [X, 0, 2, 2, 2, 0] },
  { root: 'A', family: '7', frets: [X, 0, 2, 0, 2, 0] },
  { root: 'A', family: 'maj7', frets: [X, 0, 2, 1, 2, 0] },
  { root: 'A', family: 'm', frets: [X, 0, 2, 2, 1, 0] },
  { root: 'A', family: 'm7', frets: [X, 0, 2, 0, 1, 0] },
  { root: 'A', family: 'sus2', frets: [X, 0, 2, 2, 0, 0] },
  { root: 'A', family: 'sus4', frets: [X, 0, 2, 2, 3, 0] },
  { root: 'A', family: '7sus4', frets: [X, 0, 2, 0, 3, 0] },
  { root: 'A', family: '5', frets: [X, 0, 2, 2, X, X] },
  { root: 'B', family: '7', frets: [X, 2, 1, 2, 0, 2] },
]

export const SLASH_SHAPES: readonly FixedShape[] = [
  { root: 'G', family: 'maj', bass: 'B', frets: [X, 2, 0, 0, 0, 3] },
  { root: 'G', family: 'maj', bass: 'D', frets: [X, X, 0, 0, 0, 3] },
  { root: 'C', family: 'maj', bass: 'E', frets: [0, 3, 2, 0, 1, 0] },
  { root: 'C', family: 'maj', bass: 'G', frets: [3, 3, 2, 0, 1, 0] },
  { root: 'D', family: 'maj', bass: 'F#', frets: [2, 0, 0, 2, 3, 2] },
  { root: 'D', family: 'maj', bass: 'A', frets: [X, 0, 0, 2, 3, 2] },
  { root: 'A', family: 'maj', bass: 'C#', frets: [X, 4, 2, 2, 2, 0] },
  { root: 'A', family: 'm', bass: 'G', frets: [3, 0, 2, 2, 1, 0] },
  { root: 'F', family: 'maj', bass: 'C', frets: [X, 3, 3, 2, 1, 1] },
]

const M = -99

export const MOVABLE_TEMPLATES: readonly MovableTemplate[] = [
  { family: 'maj', rootString: 6, offsets: [0, 2, 2, 1, 0, 0] },
  { family: 'm', rootString: 6, offsets: [0, 2, 2, 0, 0, 0] },
  { family: '7', rootString: 6, offsets: [0, 2, 0, 1, 0, 0] },
  { family: 'm7', rootString: 6, offsets: [0, 2, 0, 0, 0, 0] },
  { family: 'maj7', rootString: 6, offsets: [0, M, 1, 1, 0, M] },
  { family: 'sus4', rootString: 6, offsets: [0, 2, 2, 2, 0, 0] },
  { family: '7sus4', rootString: 6, offsets: [0, 2, 0, 2, 0, 0] },
  { family: 'add9', rootString: 6, offsets: [0, 2, 4, 1, 0, 0] },
  { family: '5', rootString: 6, offsets: [0, 2, 2, M, M, M] },
  { family: 'maj', rootString: 5, offsets: [M, 0, 2, 2, 2, 0] },
  { family: 'm', rootString: 5, offsets: [M, 0, 2, 2, 1, 0] },
  { family: '7', rootString: 5, offsets: [M, 0, 2, 0, 2, 0] },
  { family: 'm7', rootString: 5, offsets: [M, 0, 2, 0, 1, 0] },
  { family: 'maj7', rootString: 5, offsets: [M, 0, 2, 1, 2, 0] },
  { family: 'sus2', rootString: 5, offsets: [M, 0, 2, 2, 0, 0] },
  { family: 'sus4', rootString: 5, offsets: [M, 0, 2, 2, 3, 0] },
  { family: 'm7b5', rootString: 5, offsets: [M, 0, 1, 0, 1, M] },
  { family: '6', rootString: 5, offsets: [M, 0, 2, 2, 2, 2] },
  { family: 'm6', rootString: 5, offsets: [M, 0, 2, 2, 1, 2] },
  { family: '9', rootString: 5, offsets: [M, 0, -1, 0, 0, 0] },
  { family: 'dim', rootString: 5, offsets: [M, 0, 1, 2, 1, M] },
  { family: 'aug', rootString: 5, offsets: [M, 0, -1, -2, -2, M] },
  { family: 'dim7', rootString: 5, offsets: [M, 0, 1, -1, 1, M] },
  { family: '5', rootString: 5, offsets: [M, 0, 2, 2, M, M] },
]

/** Open-string MIDI numbers for standard tuning, low E → high e. */
export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64] as const
