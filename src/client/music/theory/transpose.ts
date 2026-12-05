import * as Interval from '@tonaljs/interval'
import * as Note from '@tonaljs/note'

import type { ChordSymbol, KeyEvent, MusicKey } from '../types'
import { chromaOf, conventionalKey, readsNaturallyIn, spellInKey } from './keys'

/** A transposition request (PLAN.md §4.3). */
export type TransposeRequest = { readonly semitones: number } | { readonly toKey: MusicKey }

export function assertSemitones(n: number): void {
  if (!Number.isInteger(n) || n < -11 || n > 11) {
    throw new RangeError('Transposition must be a whole number of semitones from -11 to 11.')
  }
}

/** The single offset a request means for a chart whose first key is `opening` (§4.3). */
export function offsetFor(request: TransposeRequest | undefined, opening: MusicKey | null): number {
  if (request === undefined) return 0
  if ('semitones' in request) {
    assertSemitones(request.semitones)
    return ((request.semitones % 12) + 12) % 12
  }
  if (opening === null) throw new RangeError('noKey')
  if (opening.mode !== request.toKey.mode) throw new RangeError('modeMismatch')
  return (chromaOf(request.toKey.tonic) - chromaOf(opening.tonic) + 12) % 12
}

/** Where a key is heading under offset `n` (§4.3): `toKey` for the opening key, else convention. */
export function targetKey(
  key: MusicKey | null,
  n: number,
  opening: MusicKey | null,
  request: TransposeRequest | undefined,
): MusicKey | null {
  if (key === null) return null
  if (n === 0) return key
  if (
    request !== undefined &&
    'toKey' in request &&
    opening !== null &&
    chromaOf(opening.tonic) === chromaOf(key.tonic) &&
    opening.mode === key.mode
  ) {
    return request.toKey
  }
  return conventionalKey(chromaOf(key.tonic) + n, key.mode)
}

/** The key in effect at a position: the last key event at or before it (§4.3). */
export function keyAt(events: readonly KeyEvent[], line: number, offset: number): KeyEvent | null {
  let found: KeyEvent | null = null
  for (const event of events) {
    if (event.line < line || (event.line === line && event.offset <= offset)) found = event
    else break
  }
  return found
}

function respell(note: string, to: MusicKey | null): string {
  return readsNaturallyIn(note, to) ? note : spellInKey(chromaOf(note), to)
}

/** Moves one root `n` semitones from key `from` to key `to`, keeping functional spelling. */
function moveRoot(root: string, n: number, from: MusicKey | null, to: MusicKey | null): string {
  if (from !== null && to !== null) {
    const moved = Note.transpose(root, Interval.distance(from.tonic, to.tonic))
    return respell(moved, to)
  }
  return spellInKey(chromaOf(root) + n, to)
}

/** Root → bass intervals a slash chord normally uses. */
const STANDARD_INTERVALS = new Set([
  '1P',
  '2m',
  '2M',
  '3m',
  '3M',
  '4P',
  '4A',
  '5d',
  '5P',
  '6m',
  '6M',
  '7m',
  '7M',
])

export interface MovedNotes {
  readonly root: string
  readonly bass: string | null
}

/**
 * Root and slash bass after moving `n` semitones (§4.3, §17 AM4). The bass is spelled from the
 * new root with the original root→bass interval, so `Eb/G` in Ab reads `E/G#`, never `E/Ab`.
 */
export function moveChord(
  chord: Pick<ChordSymbol, 'root' | 'bass'>,
  n: number,
  from: MusicKey | null,
  to: MusicKey | null,
): MovedNotes {
  if (n === 0) return { root: chord.root, bass: chord.bass }
  const root = moveRoot(chord.root, n, from, to)
  if (chord.bass === null) return { root, bass: null }
  const interval = Interval.distance(chord.root, chord.bass)
  const spelled = Note.transpose(root, interval)
  const target = (chromaOf(chord.bass) + n) % 12
  // An ordinary chord interval keeps its spelling (`E/G#`); an odd one, usually left by an
  // earlier respelling (`D#/G`), takes the key's own spelling instead (PR Round 1).
  const bass =
    STANDARD_INTERVALS.has(interval) && spelled !== '' && chromaOf(spelled) === target
      ? respell(spelled, to)
      : spellInKey(target, to)
  return { root, bass }
}

export interface TranspositionPlan {
  /** The offset in semitones, 0–11. */
  readonly n: number
  readonly opening: MusicKey | null
  /** The key in effect at a position, before and after transposition. */
  regionAt(
    line: number,
    offset: number,
  ): { readonly from: MusicKey | null; readonly to: MusicKey | null }
  /** Where one key event's key goes. */
  target(key: MusicKey | null): MusicKey | null
}

/**
 * One offset for the whole chart, applied to every key region in source order (PLAN.md §4.3,
 * Round 1 R2): a G chart that moves to D, transposed +2, reads A then E.
 */
export function planTransposition(
  keyEvents: readonly KeyEvent[],
  request: TransposeRequest | undefined,
): TranspositionPlan {
  const opening = keyEvents.find((event) => event.key !== null)?.key ?? null
  const n = offsetFor(request, opening)
  const target = (key: MusicKey | null): MusicKey | null => targetKey(key, n, opening, request)
  return {
    n,
    opening,
    target,
    regionAt(line, offset) {
      const event = keyAt(keyEvents, line, offset)
      const from = event?.key ?? null
      return { from, to: target(from) }
    },
  }
}
