import type { QualityFamily } from '../../types'

/**
 * Original standard-tuning ukulele voicing collection (G4-C4-E4-A4, re-entrant).
 * Frets run string 4 (G) -> string 1 (A); -1 is muted. Every entry is validated by an
 * independent MIDI/pitch-class oracle in tests/unit/music/e5-ukulele-bass.test.ts.
 */
export type UkuleleFrets = readonly [number, number, number, number]

export interface UkuleleFixedShape {
  readonly root: string
  readonly family: QualityFamily
  readonly bass?: string
  readonly frets: UkuleleFrets
}

export interface UkuleleMovableTemplate {
  readonly family: QualityFamily
  /** Root pitch class (0..11) when `anchorFret === 0`. All sounded offsets are `>= 0`. */
  readonly anchorPitch: number
  /** Frets relative to `anchorFret`; `-99` marks a muted string. */
  readonly offsets: UkuleleFrets
}

export interface UkuleleSlashTemplate {
  readonly family: QualityFamily
  /** Semitone interval from root to slash bass (e.g., 4 for major/3, 7 for major/5). */
  readonly bassInterval: number
  /** Root pitch class (0..11) when `anchorFret === 0`. All sounded offsets are `>= 0`. */
  readonly anchorPitch: number
  readonly offsets: UkuleleFrets
}

/** Open-string MIDI numbers for standard re-entrant tuning: G4, C4, E4, A4. */
export const UKULELE_STANDARD_TUNING = [67, 60, 64, 69] as const

export const UKULELE_OPEN_SHAPES: readonly UkuleleFixedShape[] = [
  { root: 'C', family: 'maj', frets: [0, 0, 0, 3] },
  { root: 'C', family: '7', frets: [0, 0, 0, 1] },
  { root: 'C', family: 'maj7', frets: [0, 0, 0, 2] },
  { root: 'C', family: '6', frets: [0, 0, 0, 0] },
  { root: 'C', family: 'sus2', frets: [0, 2, 3, 3] },
  { root: 'C', family: 'sus4', frets: [0, 0, 1, 3] },
  { root: 'C', family: '7sus4', frets: [0, 0, 1, 1] },
  { root: 'C', family: 'add9', frets: [0, 2, 0, 3] },
  { root: 'C', family: 'aug', frets: [1, 0, 0, 3] },
  { root: 'D', family: 'maj', frets: [2, 2, 2, 0] },
  { root: 'D', family: 'm', frets: [2, 2, 1, 0] },
  { root: 'D', family: '7', frets: [2, 2, 2, 3] },
  { root: 'D', family: 'm7', frets: [2, 2, 1, 3] },
  { root: 'D', family: 'maj7', frets: [2, 2, 2, 4] },
  { root: 'D', family: 'sus2', frets: [2, 2, 0, 0] },
  { root: 'D', family: 'sus4', frets: [2, 2, 3, 0] },
  { root: 'Eb', family: 'maj', frets: [0, 3, 3, 1] },
  { root: 'E', family: 'maj', frets: [4, 4, 4, 2] },
  { root: 'E', family: 'm', frets: [0, 4, 3, 2] },
  { root: 'E', family: '7', frets: [1, 2, 0, 2] },
  { root: 'E', family: 'm7', frets: [0, 2, 0, 2] },
  { root: 'E', family: 'maj7', frets: [1, 3, 0, 2] },
  { root: 'E', family: 'm7b5', frets: [0, 2, 0, 1] },
  { root: 'F', family: 'maj', frets: [2, 0, 1, 0] },
  { root: 'F', family: 'm', frets: [1, 0, 1, 3] },
  { root: 'F', family: '7', frets: [2, 3, 1, 0] },
  { root: 'F', family: 'm7', frets: [1, 3, 1, 3] },
  { root: 'F', family: 'maj7', frets: [2, 4, 1, 3] },
  { root: 'F', family: 'add9', frets: [0, 0, 1, 0] },
  { root: 'F', family: '9', frets: [0, 3, 1, 0] },
  { root: 'G', family: 'maj', frets: [0, 2, 3, 2] },
  { root: 'G', family: 'm', frets: [0, 2, 3, 1] },
  { root: 'G', family: '7', frets: [0, 2, 1, 2] },
  { root: 'G', family: 'm7', frets: [0, 2, 1, 1] },
  { root: 'G', family: 'maj7', frets: [0, 2, 2, 2] },
  { root: 'G', family: 'sus2', frets: [0, 2, 3, 0] },
  { root: 'G', family: 'sus4', frets: [0, 2, 3, 3] },
  { root: 'G', family: '7sus4', frets: [0, 2, 1, 3] },
  { root: 'G', family: 'add9', frets: [2, 2, 3, 2] },
  { root: 'G', family: 'm6', frets: [0, 2, 0, 1] },
  { root: 'G', family: 'dim', frets: [0, 1, 3, 1] },
  { root: 'G', family: 'dim7', frets: [0, 1, 0, 1] },
  { root: 'A', family: 'maj', frets: [2, 1, 0, 0] },
  { root: 'A', family: 'm', frets: [2, 0, 0, 0] },
  { root: 'A', family: '7', frets: [0, 1, 0, 0] },
  { root: 'A', family: 'm7', frets: [0, 0, 0, 0] },
  { root: 'A', family: 'maj7', frets: [1, 1, 0, 0] },
  { root: 'A', family: 'sus2', frets: [4, 4, 0, 0] },
  { root: 'A', family: 'sus4', frets: [2, 2, 0, 0] },
  { root: 'A', family: '7sus4', frets: [0, 2, 0, 0] },
  { root: 'A', family: 'm6', frets: [2, 0, 2, 0] },
  { root: 'B', family: '7', frets: [4, 3, 2, 0] },
  { root: 'B', family: 'm7b5', frets: [4, 2, 1, 0] },
]

export const UKULELE_SLASH_SHAPES: readonly UkuleleFixedShape[] = [
  { root: 'F', family: 'maj', bass: 'C', frets: [2, 0, 1, 0] },
  { root: 'G', family: 'maj', bass: 'D', frets: [0, 2, 3, 2] },
  { root: 'A', family: 'maj', bass: 'C#', frets: [2, 1, 0, 0] },
  { root: 'C', family: 'maj', bass: 'E', frets: [0, 4, 0, 3] },
  { root: 'A', family: 'm', bass: 'C', frets: [2, 0, 0, 0] },
  { root: 'E', family: 'm', bass: 'D', frets: [0, 2, 0, 2] },
  { root: 'F', family: 'm', bass: 'C', frets: [1, 0, 1, 3] },
]

export const UKULELE_SLASH_TEMPLATES: readonly UkuleleSlashTemplate[] = [
  // maj/3 (A/C# movable form; C-string carries the major third as lowest pitch)
  { family: 'maj', bassInterval: 4, anchorPitch: 9, offsets: [2, 1, 0, 0] },
  // maj/5 (F/C movable form; C-string carries the perfect fifth as lowest pitch)
  { family: 'maj', bassInterval: 7, anchorPitch: 5, offsets: [2, 0, 1, 0] },
  // m/b3 (Am/C movable form; C-string carries the minor third as lowest pitch)
  { family: 'm', bassInterval: 3, anchorPitch: 9, offsets: [2, 0, 0, 0] },
  // m/5 (Fm/C movable form; C-string carries the perfect fifth as lowest pitch)
  { family: 'm', bassInterval: 7, anchorPitch: 5, offsets: [1, 0, 1, 3] },
  // m/b7 (Em/D movable form; C-string carries the flat seventh as lowest pitch)
  { family: 'm', bassInterval: 10, anchorPitch: 4, offsets: [0, 2, 0, 2] },
]

export const UKULELE_MOVABLE_TEMPLATES: readonly UkuleleMovableTemplate[] = [
  // maj (C, A, F, G forms keep every root low on the neck)
  { family: 'maj', anchorPitch: 0, offsets: [0, 0, 0, 3] },
  { family: 'maj', anchorPitch: 9, offsets: [2, 1, 0, 0] },
  { family: 'maj', anchorPitch: 5, offsets: [2, 0, 1, 0] },
  { family: 'maj', anchorPitch: 7, offsets: [0, 2, 3, 2] },
  // m (Am, Dm, Fm forms)
  { family: 'm', anchorPitch: 9, offsets: [2, 0, 0, 0] },
  { family: 'm', anchorPitch: 2, offsets: [2, 2, 1, 0] },
  { family: 'm', anchorPitch: 5, offsets: [1, 0, 1, 3] },
  // 5 (C5, G5 forms)
  { family: '5', anchorPitch: 0, offsets: [0, 0, 3, 3] },
  { family: '5', anchorPitch: 7, offsets: [0, 2, 3, -99] },
  // sus2 (Csus2, Gsus2, Dsus2 forms)
  { family: 'sus2', anchorPitch: 0, offsets: [0, 2, 3, 3] },
  { family: 'sus2', anchorPitch: 7, offsets: [0, 2, 3, 0] },
  { family: 'sus2', anchorPitch: 2, offsets: [2, 2, 0, 0] },
  // sus4 (Csus4, Gsus4, Dsus4, Asus4 forms)
  { family: 'sus4', anchorPitch: 0, offsets: [0, 0, 1, 3] },
  { family: 'sus4', anchorPitch: 7, offsets: [0, 2, 3, 3] },
  { family: 'sus4', anchorPitch: 2, offsets: [2, 2, 3, 0] },
  { family: 'sus4', anchorPitch: 9, offsets: [2, 2, 0, 0] },
  // 7 (C7, A7, G7, F7 forms)
  { family: '7', anchorPitch: 0, offsets: [0, 0, 0, 1] },
  { family: '7', anchorPitch: 9, offsets: [0, 1, 0, 0] },
  { family: '7', anchorPitch: 7, offsets: [0, 2, 1, 2] },
  { family: '7', anchorPitch: 5, offsets: [2, 3, 1, 0] },
  // maj7 (Cmaj7, Amaj7, Gmaj7 forms)
  { family: 'maj7', anchorPitch: 0, offsets: [0, 0, 0, 2] },
  { family: 'maj7', anchorPitch: 9, offsets: [1, 1, 0, 0] },
  { family: 'maj7', anchorPitch: 7, offsets: [0, 2, 2, 2] },
  // m7 (Am7, Dm7, Em7 forms)
  { family: 'm7', anchorPitch: 9, offsets: [0, 0, 0, 0] },
  { family: 'm7', anchorPitch: 2, offsets: [2, 2, 1, 3] },
  { family: 'm7', anchorPitch: 4, offsets: [0, 2, 0, 2] },
  // 7sus4 (C7sus4, A7sus4, G7sus4 forms)
  { family: '7sus4', anchorPitch: 0, offsets: [0, 0, 1, 1] },
  { family: '7sus4', anchorPitch: 9, offsets: [0, 2, 0, 0] },
  { family: '7sus4', anchorPitch: 7, offsets: [0, 2, 1, 3] },
  // 6 (C6 flat barre)
  { family: '6', anchorPitch: 0, offsets: [0, 0, 0, 0] },
  // m6 (Gm6, Am6 forms)
  { family: 'm6', anchorPitch: 7, offsets: [0, 2, 0, 1] },
  { family: 'm6', anchorPitch: 9, offsets: [2, 0, 2, 0] },
  // add9 (Cadd9, Fadd9, Gadd9 forms)
  { family: 'add9', anchorPitch: 0, offsets: [0, 2, 0, 3] },
  { family: 'add9', anchorPitch: 5, offsets: [0, 0, 1, 0] },
  { family: 'add9', anchorPitch: 7, offsets: [2, 2, 3, 2] },
  // 9 (F9 movable barre form)
  { family: '9', anchorPitch: 5, offsets: [0, 3, 1, 0] },
  // m7b5 (Em7b5, Bm7b5 forms)
  { family: 'm7b5', anchorPitch: 4, offsets: [0, 2, 0, 1] },
  { family: 'm7b5', anchorPitch: 11, offsets: [4, 2, 1, 0] },
  // dim (Gdim movable form)
  { family: 'dim', anchorPitch: 7, offsets: [0, 1, 3, 1] },
  // dim7 (symmetric every 3 semitones)
  { family: 'dim7', anchorPitch: 7, offsets: [0, 1, 0, 1] },
  { family: 'dim7', anchorPitch: 10, offsets: [0, 1, 0, 1] },
  { family: 'dim7', anchorPitch: 1, offsets: [0, 1, 0, 1] },
  { family: 'dim7', anchorPitch: 4, offsets: [0, 1, 0, 1] },
  // aug (symmetric every 4 semitones)
  { family: 'aug', anchorPitch: 0, offsets: [1, 0, 0, 3] },
  { family: 'aug', anchorPitch: 4, offsets: [1, 0, 0, 3] },
  { family: 'aug', anchorPitch: 8, offsets: [1, 0, 0, 3] },
]
