import { chromaOf } from '../../theory/keys'
import type { ChordSymbol } from '../../types'
import type { InstrumentAdapter, Unavailable } from '../types'
import {
  BASS_MOVABLE_TEMPLATES,
  BASS_OPEN_SHAPES,
  BASS_SLASH_SHAPES,
  BASS_SLASH_TEMPLATES,
  BASS_STANDARD_TUNING,
  type BassFrets,
} from './voicings'

export type { BassFrets } from './voicings'

export interface BassDiagram {
  readonly status: 'ok'
  /** E1-A1-D2-G2 (string 4 -> string 1); -1 muted, 0 open, otherwise fret number. */
  readonly frets: BassFrets
  /** Top fret shown on the 5-row diagram (1 for open-position shapes). */
  readonly baseFret: number
  /** Lowest sounding string index (0..3), carrying the bass/root pitch. */
  readonly bassString: 0 | 1 | 2 | 3
  /** Spelled bass note name (`sounding.bass ?? sounding.root`). */
  readonly bassNote: string
  /** Spelled slash bass when it differs in pitch class from the root, else `null`. */
  readonly slashBass: string | null
  readonly source: 'open' | 'movable' | 'slash'
}

const MUTED = -99
const MAX_FRET = 15

function baseFretOf(frets: BassFrets): number {
  const fretted = frets.filter((fret) => fret > 0)
  if (fretted.length === 0 || Math.max(...fretted) <= 5) return 1
  return Math.min(...fretted)
}

function instantiate(offsets: BassFrets, anchorFret: number): BassFrets | null {
  const at = (index: number): number => {
    const offset = offsets[index] ?? MUTED
    return offset === MUTED ? -1 : anchorFret + offset
  }
  const frets: BassFrets = [at(0), at(1), at(2), at(3)]
  const playable = offsets.every((offset, index) => {
    const fret = frets[index] ?? -1
    return offset === MUTED || (fret >= 0 && fret <= MAX_FRET)
  })
  return playable ? frets : null
}

function bassStringOf(
  frets: BassFrets,
): { readonly string: 0 | 1 | 2 | 3; readonly pitchClass: number } | null {
  let bestString: 0 | 1 | 2 | 3 | null = null
  let bestMidi = Number.POSITIVE_INFINITY
  for (let index = 0; index < frets.length; index += 1) {
    const fret = frets[index] ?? -1
    if (fret < 0) continue
    const midi = (BASS_STANDARD_TUNING[index] ?? 0) + fret
    // Strict `<` breaks unison ties in favour of the lower-indexed (thicker) string.
    if (midi < bestMidi) {
      bestMidi = midi
      bestString = index as 0 | 1 | 2 | 3
    }
  }
  return bestString === null ? null : { string: bestString, pitchClass: bestMidi % 12 }
}

function lookup(sounding: ChordSymbol): {
  readonly frets: BassFrets
  readonly bassString: 0 | 1 | 2 | 3
  readonly source: BassDiagram['source']
} | null {
  const family = sounding.quality?.family
  if (family === null || family === undefined) return null
  const root = chromaOf(sounding.root)
  const bass = sounding.bass === null ? null : chromaOf(sounding.bass)

  if (bass !== null && bass !== root) {
    const fixed = BASS_SLASH_SHAPES.find(
      (entry) =>
        entry.family === family &&
        chromaOf(entry.root) === root &&
        entry.bass !== undefined &&
        chromaOf(entry.bass) === bass,
    )
    if (fixed !== undefined) {
      const lowest = bassStringOf(fixed.frets)
      if (lowest !== null && lowest.pitchClass === bass) {
        return { frets: fixed.frets, bassString: lowest.string, source: 'slash' }
      }
    }
    const bassInterval = (bass - root + 12) % 12
    let bestSlash: {
      readonly frets: BassFrets
      readonly bassString: 0 | 1 | 2 | 3
      readonly source: 'slash'
    } | null = null
    for (const template of BASS_SLASH_TEMPLATES) {
      if (template.family !== family || template.bassInterval !== bassInterval) continue
      const openPitch = BASS_STANDARD_TUNING[template.bassString]
      const lowest = (bass - (openPitch % 12) + 12) % 12
      for (const anchorFret of [lowest, lowest + 12]) {
        const frets = instantiate(template.offsets, anchorFret)
        if (frets === null) continue
        const foundBass = bassStringOf(frets)
        if (foundBass === null || foundBass.pitchClass !== bass) continue
        if (bestSlash === null || Math.max(...frets) < Math.max(...bestSlash.frets)) {
          bestSlash = { frets, bassString: foundBass.string, source: 'slash' }
        }
        break
      }
    }
    return bestSlash
  }

  const open = BASS_OPEN_SHAPES.find(
    (entry) => entry.family === family && chromaOf(entry.root) === root,
  )
  if (open !== undefined) {
    const lowest = bassStringOf(open.frets)
    if (lowest !== null && lowest.pitchClass === root) {
      return { frets: open.frets, bassString: lowest.string, source: 'open' }
    }
  }

  let best: {
    readonly frets: BassFrets
    readonly bassString: 0 | 1 | 2 | 3
    readonly source: 'open' | 'movable'
  } | null = null
  for (const template of BASS_MOVABLE_TEMPLATES) {
    if (template.family !== family) continue
    const openPitch = BASS_STANDARD_TUNING[template.rootString]
    const lowest = (root - (openPitch % 12) + 12) % 12
    for (const rootFret of [lowest, lowest + 12]) {
      const frets = instantiate(template.offsets, rootFret)
      if (frets === null) continue
      const foundBass = bassStringOf(frets)
      if (foundBass === null || foundBass.pitchClass !== root) continue
      if (best === null || Math.max(...frets) < Math.max(...best.frets)) {
        best = {
          frets,
          bassString: foundBass.string,
          source: rootFret === 0 ? 'open' : 'movable',
        }
      }
      break
    }
  }
  return best
}

/** Standard-tuning (EADG) 4-string bass chord-tone diagrams (MUS-11, MUS-07). */
export const bass: InstrumentAdapter<BassDiagram> = {
  id: 'bass',
  supportsCapo: false,
  diagram(sounding) {
    if (sounding.quality === null) {
      return { status: 'unavailable', reason: 'notAChord' } satisfies Unavailable
    }
    const found = lookup(sounding)
    if (found === null) return { status: 'unavailable', reason: 'noVoicing' }
    const slashBass =
      sounding.bass !== null && chromaOf(sounding.bass) !== chromaOf(sounding.root)
        ? sounding.bass
        : null
    return {
      status: 'ok',
      frets: found.frets,
      baseFret: baseFretOf(found.frets),
      bassString: found.bassString,
      bassNote: slashBass ?? sounding.root,
      slashBass,
      source: found.source,
    }
  },
}
