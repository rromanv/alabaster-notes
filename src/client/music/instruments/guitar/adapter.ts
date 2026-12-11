import { chromaOf } from '../../theory/keys'
import { shapeChord } from '../../theory/capo'
import type { ChordSymbol } from '../../types'
import type { InstrumentAdapter, Unavailable } from '../types'
import { matchCustomChord } from './define'
import {
  MOVABLE_TEMPLATES,
  OPEN_SHAPES,
  SLASH_SHAPES,
  STANDARD_TUNING,
  type Frets,
} from './voicings'

export interface GuitarDiagram {
  readonly status: 'ok'
  /** Low E → high e; -1 muted, 0 open, otherwise the fret above the capo. */
  readonly frets: Frets
  /** The fret the diagram's top row shows (1 for open-position shapes). */
  readonly baseFret: number
  readonly barre: {
    readonly fret: number
    readonly fromString: number
    readonly toString: number
  } | null
  readonly source: 'open' | 'movable' | 'slash' | 'custom'
  readonly capo: number
  /** The shape actually fingered (after the capo). */
  readonly shape: ChordSymbol
}

const MUTED = -99
const MAX_FRET = 15

function frettedSpan(frets: Frets): number {
  const fretted = frets.filter((fret) => fret > 0)
  return fretted.length === 0 ? 0 : Math.max(...fretted) - Math.min(...fretted)
}

function baseFretOf(frets: Frets): number {
  const fretted = frets.filter((fret) => fret > 0)
  if (fretted.length === 0 || Math.max(...fretted) <= 5) return 1
  return Math.min(...fretted)
}

function instantiate(offsets: Frets, rootFret: number): Frets | null {
  const at = (i: number): number => {
    const offset = offsets[i] ?? MUTED
    return offset === MUTED ? -1 : rootFret + offset
  }
  const frets: Frets = [at(0), at(1), at(2), at(3), at(4), at(5)]
  const playable = offsets.every((offset, i) => {
    const fret = frets[i] ?? -1
    return offset === MUTED || (fret >= 0 && fret <= MAX_FRET)
  })
  return playable ? frets : null
}

/**
 * The barre a movable shape needs (PR Round 1): the run of strings from high e downward that are
 * all sounded at or above the root fret, spanning the root-fret strings in it. A barre never
 * crosses a muted string or one fretted lower.
 */
function barreOf(offsets: Frets, rootFret: number): GuitarDiagram['barre'] {
  const atRoot: number[] = []
  for (let string = offsets.length - 1; string >= 0; string -= 1) {
    const offset = offsets[string] ?? MUTED
    if (offset === MUTED || offset < 0) break
    if (offset === 0) atRoot.push(string)
  }
  const fromString = atRoot[atRoot.length - 1]
  const toString = atRoot[0]
  if (atRoot.length < 2 || fromString === undefined || toString === undefined) return null
  return { fret: rootFret, fromString, toString }
}

function lookup(shape: ChordSymbol): Omit<GuitarDiagram, 'status' | 'capo' | 'shape'> | null {
  const family = shape.quality?.family
  if (family === null || family === undefined) return null
  const root = chromaOf(shape.root)
  const bass = shape.bass === null ? null : chromaOf(shape.bass)
  if (bass !== null && bass !== root) {
    const slash = SLASH_SHAPES.find(
      (entry) =>
        entry.family === family &&
        chromaOf(entry.root) === root &&
        entry.bass !== undefined &&
        chromaOf(entry.bass) === bass,
    )
    return slash === undefined
      ? null
      : { frets: slash.frets, baseFret: baseFretOf(slash.frets), barre: null, source: 'slash' }
  }
  const open = OPEN_SHAPES.find((entry) => entry.family === family && chromaOf(entry.root) === root)
  if (open !== undefined) {
    return { frets: open.frets, baseFret: baseFretOf(open.frets), barre: null, source: 'open' }
  }
  let best: Omit<GuitarDiagram, 'status' | 'capo' | 'shape'> | null = null
  for (const template of MOVABLE_TEMPLATES) {
    if (template.family !== family) continue
    const openPitch = STANDARD_TUNING[template.rootString === 6 ? 0 : 1]
    const lowest = (root - (openPitch % 12) + 12) % 12
    // The template at its lowest playable position; at fret 0 it is an open shape.
    for (const rootFret of [lowest, lowest + 12]) {
      const frets = instantiate(template.offsets, rootFret)
      if (frets === null) continue
      if (best === null || Math.max(...frets) < Math.max(...best.frets)) {
        best = {
          frets,
          baseFret: baseFretOf(frets),
          barre: rootFret === 0 ? null : barreOf(template.offsets, rootFret),
          source: rootFret === 0 ? 'open' : 'movable',
        }
      }
      break
    }
  }
  return best
}

/** Guitar chord diagrams from the original collection + `{define}` overrides (MUS-05, EDT-11). */
export const guitar: InstrumentAdapter<GuitarDiagram> = {
  id: 'guitar',
  supportsCapo: true,
  diagram(sounding, { capo, regionKey, customChords }) {
    const shape = shapeChord(sounding, capo, regionKey)
    const custom = matchCustomChord(shape, customChords)
    if (custom !== null) {
      return {
        status: 'ok',
        frets: custom.frets,
        baseFret: custom.baseFret,
        barre: null,
        source: 'custom',
        capo,
        shape,
      }
    }
    if (sounding.quality === null)
      return { status: 'unavailable', reason: 'notAChord' } satisfies Unavailable
    const found = lookup(shape)
    if (found === null) return { status: 'unavailable', reason: 'noVoicing' }
    return { status: 'ok', ...found, capo, shape }
  },
}

export { frettedSpan }
