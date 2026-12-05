import type { ChordSymbol, MusicKey } from '../types'
import { chromaOf, conventionalKey } from './keys'
import { moveChord } from './transpose'

export function assertCapo(capo: number): void {
  if (!Number.isInteger(capo) || capo < 0 || capo > 11) {
    throw new RangeError('Capo must be a whole fret from 0 to 11.')
  }
}

/** The key the shapes are in: sounding key − capo, conventionally spelled (PLAN.md §4.4). */
export function shapeKey(sounding: MusicKey | null, capo: number): MusicKey | null {
  assertCapo(capo)
  if (sounding === null || capo === 0) return sounding
  return conventionalKey(chromaOf(sounding.tonic) - capo + 12, sounding.mode)
}

/**
 * The shape to play for a sounding chord with a capo (MUS-03): root and slash bass move down
 * `capo` semitones. The sounding chord, key and source never change.
 */
export function shapeChord<T extends Pick<ChordSymbol, 'root' | 'bass'>>(
  sounding: T,
  capo: number,
  soundingKey: MusicKey | null,
): T {
  assertCapo(capo)
  if (capo === 0) return sounding
  const moved = moveChord(sounding, 12 - capo, soundingKey, shapeKey(soundingKey, capo))
  return { ...sounding, root: moved.root, bass: moved.bass }
}

/** The capo that turns `shape`-key shapes into the `sounding` key (Bb sounding, G shapes → 3). */
export function capoForShapes(sounding: MusicKey, shape: MusicKey): number {
  return (chromaOf(sounding.tonic) - chromaOf(shape.tonic) + 12) % 12
}
