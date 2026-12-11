import { shapeChord } from '../../theory/capo'
import { chromaOf } from '../../theory/keys'
import type { ChordSymbol } from '../../types'
import type { InstrumentAdapter, Unavailable } from '../types'
import {
  UKULELE_MOVABLE_TEMPLATES,
  UKULELE_OPEN_SHAPES,
  UKULELE_SLASH_SHAPES,
  UKULELE_SLASH_TEMPLATES,
  UKULELE_STANDARD_TUNING,
  type UkuleleFrets,
} from './voicings'

export type { UkuleleFrets } from './voicings'

export interface UkuleleDiagram {
  readonly status: 'ok'
  /** G4-C4-E4-A4 (string 4 -> string 1); -1 muted, 0 open, otherwise fret above the capo. */
  readonly frets: UkuleleFrets
  /** Top fret shown on the 5-row diagram (1 for open-position shapes). */
  readonly baseFret: number
  readonly barre: {
    readonly fret: number
    readonly fromString: number
    readonly toString: number
  } | null
  readonly source: 'open' | 'movable' | 'slash'
  readonly capo: number
  /** The shape actually fingered (after the capo). */
  readonly shape: ChordSymbol
}

const MUTED = -99
const MAX_FRET = 15

function baseFretOf(frets: UkuleleFrets): number {
  const fretted = frets.filter((fret) => fret > 0)
  if (fretted.length === 0 || Math.max(...fretted) <= 5) return 1
  return Math.min(...fretted)
}

function instantiate(offsets: UkuleleFrets, anchorFret: number): UkuleleFrets | null {
  const at = (index: number): number => {
    const offset = offsets[index] ?? MUTED
    return offset === MUTED ? -1 : anchorFret + offset
  }
  const frets: UkuleleFrets = [at(0), at(1), at(2), at(3)]
  const playable = offsets.every((offset, index) => {
    const fret = frets[index] ?? -1
    return offset === MUTED || (fret >= 0 && fret <= MAX_FRET)
  })
  return playable ? frets : null
}

function barreOf(offsets: UkuleleFrets, anchorFret: number): UkuleleDiagram['barre'] {
  if (anchorFret <= 0) return null
  const atAnchor: number[] = []
  for (let string = offsets.length - 1; string >= 0; string -= 1) {
    const offset = offsets[string] ?? MUTED
    if (offset === MUTED || offset < 0) break
    if (offset === 0) atAnchor.push(string)
  }
  const fromString = atAnchor[atAnchor.length - 1]
  const toString = atAnchor[0]
  if (atAnchor.length < 2 || fromString === undefined || toString === undefined) return null
  return { fret: anchorFret, fromString, toString }
}

function lowestPitchClass(frets: UkuleleFrets): number | null {
  let lowestMidi = Number.POSITIVE_INFINITY
  for (let string = 0; string < frets.length; string += 1) {
    const fret = frets[string] ?? -1
    if (fret < 0) continue
    const midi = (UKULELE_STANDARD_TUNING[string] ?? 0) + fret
    if (midi < lowestMidi) lowestMidi = midi
  }
  return Number.isFinite(lowestMidi) ? lowestMidi % 12 : null
}

function lookup(shape: ChordSymbol): Omit<UkuleleDiagram, 'status' | 'capo' | 'shape'> | null {
  const family = shape.quality?.family
  if (family === null || family === undefined) return null
  const root = chromaOf(shape.root)
  const bass = shape.bass === null ? null : chromaOf(shape.bass)

  if (bass !== null && bass !== root) {
    const fixed = UKULELE_SLASH_SHAPES.find(
      (entry) =>
        entry.family === family &&
        chromaOf(entry.root) === root &&
        entry.bass !== undefined &&
        chromaOf(entry.bass) === bass,
    )
    if (fixed !== undefined) {
      return { frets: fixed.frets, baseFret: baseFretOf(fixed.frets), barre: null, source: 'slash' }
    }
    const bassInterval = (bass - root + 12) % 12
    let bestSlash: Omit<UkuleleDiagram, 'status' | 'capo' | 'shape'> | null = null
    for (const template of UKULELE_SLASH_TEMPLATES) {
      if (template.family !== family || template.bassInterval !== bassInterval) continue
      const anchorFret = (root - template.anchorPitch + 12) % 12
      const frets = instantiate(template.offsets, anchorFret)
      if (frets === null || lowestPitchClass(frets) !== bass) continue
      if (bestSlash === null || Math.max(...frets) < Math.max(...bestSlash.frets)) {
        bestSlash = {
          frets,
          baseFret: baseFretOf(frets),
          barre: barreOf(template.offsets, anchorFret),
          source: 'slash',
        }
      }
    }
    return bestSlash
  }

  const open = UKULELE_OPEN_SHAPES.find(
    (entry) => entry.family === family && chromaOf(entry.root) === root,
  )
  if (open !== undefined) {
    return { frets: open.frets, baseFret: baseFretOf(open.frets), barre: null, source: 'open' }
  }

  let best: Omit<UkuleleDiagram, 'status' | 'capo' | 'shape'> | null = null
  for (const template of UKULELE_MOVABLE_TEMPLATES) {
    if (template.family !== family) continue
    const anchorFret = (root - template.anchorPitch + 12) % 12
    const frets = instantiate(template.offsets, anchorFret)
    if (frets === null) continue
    if (best === null || Math.max(...frets) < Math.max(...best.frets)) {
      best = {
        frets,
        baseFret: baseFretOf(frets),
        barre: barreOf(template.offsets, anchorFret),
        source: anchorFret === 0 ? 'open' : 'movable',
      }
    }
  }
  return best
}

/** Standard-tuning (GCEA) ukulele chord diagrams (MUS-11, MUS-07). */
export const ukulele: InstrumentAdapter<UkuleleDiagram> = {
  id: 'ukulele',
  supportsCapo: true,
  diagram(sounding, { capo, regionKey }) {
    if (sounding.quality === null) {
      return { status: 'unavailable', reason: 'notAChord' } satisfies Unavailable
    }
    const shape = shapeChord(sounding, capo, regionKey)
    const found = lookup(shape)
    if (found === null) return { status: 'unavailable', reason: 'noVoicing' }
    return { status: 'ok', ...found, capo, shape }
  },
}
