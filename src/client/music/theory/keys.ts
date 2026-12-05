import * as Key from '@tonaljs/key'
import * as Note from '@tonaljs/note'

import type { KeyMode, MusicKey } from '../types'
import { toAscii } from './accidentals'

/** Conventional key spellings by pitch class (PLAN.md §4.3, owner assumption A2). */
const MAJOR_TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const
const MINOR_TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'] as const

/** Spelling for charts without a key, and for C major / A minor (§4.3). */
export const NEUTRAL = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const

function at(table: readonly string[], chroma: number): string {
  return table[((chroma % 12) + 12) % 12] ?? 'C'
}

/** Pitch class 0–11 of an ASCII note name. */
export function chromaOf(note: string): number {
  const chroma = Note.chroma(note)
  return Number.isFinite(chroma) ? chroma : 0
}

export function conventionalKey(chroma: number, mode: KeyMode): MusicKey {
  return { tonic: at(mode === 'major' ? MAJOR_TONICS : MINOR_TONICS, chroma), mode }
}

export function formatKey(key: MusicKey): string {
  return key.mode === 'minor' ? `${key.tonic}m` : key.tonic
}

const KEY_VALUE = /^([A-G][#b♯♭]?)(\s*(?:m|min|minor|-)|\s*(?:maj|major))?$/

export interface ReadKey {
  readonly key: MusicKey
  /** Where the tonic sits in the value. */
  readonly tonicStart: number
  readonly tonicEnd: number
}

/** Reads a `{key}` value: `G`, `Bb`, `F#m`, `Ebmin`, `A minor`, `D major` (§3.4). */
export function parseKey(value: string): ReadKey | null {
  const match = KEY_VALUE.exec(value)
  const tonic = match?.[1]
  if (match === null || tonic === undefined) return null
  const quality = (match[2] ?? '').trim()
  const mode: KeyMode = quality === '' || quality.startsWith('maj') ? 'major' : 'minor'
  return { key: { tonic: toAscii(tonic), mode }, tonicStart: 0, tonicEnd: tonic.length }
}

/** The key's scale, spelled. Minor keys include the raised 6th and 7th (melodic/harmonic). */
export function scaleOf(key: MusicKey): readonly string[] {
  if (key.mode === 'major') return Key.majorKey(key.tonic).scale
  const minor = Key.minorKey(key.tonic)
  return [...minor.natural.scale, ...minor.melodic.scale.slice(5)]
}

function alterationOf(key: MusicKey): number {
  return key.mode === 'major'
    ? Key.majorKey(key.tonic).alteration
    : Key.minorKey(key.tonic).alteration
}

/** A pitch class spelled the way the key would write it (§4.3). */
export function spellInKey(chroma: number, key: MusicKey | null): string {
  if (key === null) return at(NEUTRAL, chroma)
  const inScale = scaleOf(key).find(
    (note) => chromaOf(note) === ((chroma % 12) + 12) % 12 && Math.abs(Note.get(note).alt) <= 1,
  )
  if (inScale !== undefined) return inScale
  const alteration = alterationOf(key)
  if (alteration > 0) return at(SHARPS, chroma)
  if (alteration < 0) return at(FLATS, chroma)
  return at(NEUTRAL, chroma)
}

const RARE = new Set(['Cb', 'Fb', 'E#', 'B#'])

/** Whether a spelled note reads naturally in the key: one accidental at most, and no
 * `Cb/Fb/E#/B#` unless the key's scale has it. */
export function readsNaturallyIn(note: string, key: MusicKey | null): boolean {
  const { alt, empty } = Note.get(note)
  if (empty || Math.abs(alt) > 1) return false
  if (!RARE.has(note)) return true
  return key !== null && scaleOf(key).includes(note)
}
