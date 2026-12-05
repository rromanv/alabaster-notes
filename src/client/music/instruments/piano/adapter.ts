import * as Note from '@tonaljs/note'

import { chromaOf } from '../../theory/keys'
import type { InstrumentAdapter } from '../types'

export interface PianoKey {
  readonly midi: number
  /** Spelled name (`Cb` sits on the key B). */
  readonly name: string
  readonly role: 'bass' | 'tone'
}

export interface PianoDiagram {
  readonly status: 'ok'
  /** Lowest first. A slash chord's bass is the first key. */
  readonly keys: readonly PianoKey[]
  /** The slash bass, when it differs from the root. */
  readonly slashBass: string | null
  /** Whole octaves C…B that cover the voicing (MIDI, inclusive), always within C2–B5. */
  readonly range: { readonly low: number; readonly high: number }
}

const C2 = 36
const C3 = 48

/**
 * A basic piano view (MUS-06, PLAN.md §7.3). The bass sits at octave 2 for slash chords; chord
 * tones stack in close position from the root at octave 3. Tonal's widest interval is a 13th
 * (21 semitones), so the top key is at most 59 + 21 = 80 ≤ B5 and no tone is ever dropped.
 */
export const piano: InstrumentAdapter<PianoDiagram> = {
  id: 'piano',
  supportsCapo: false,
  diagram(sounding) {
    if (sounding.quality === null) return { status: 'unavailable', reason: 'notAChord' }
    const rootChroma = chromaOf(sounding.root)
    const keys: PianoKey[] = []
    const slashBass =
      sounding.bass !== null && chromaOf(sounding.bass) !== rootChroma ? sounding.bass : null
    const slash = slashBass !== null
    if (slashBass !== null)
      keys.push({ midi: C2 + chromaOf(slashBass), name: slashBass, role: 'bass' })
    let previous = -1
    sounding.quality.intervals.forEach((interval, index) => {
      const name = Note.transpose(sounding.root, interval)
      const chroma = chromaOf(name)
      const midi =
        index === 0 ? C3 + rootChroma : previous + ((chroma - (previous % 12) + 12) % 12 || 12)
      previous = midi
      keys.push({ midi, name, role: index === 0 && !slash ? 'bass' : 'tone' })
    })
    const midis = keys.map((key) => key.midi)
    const low = Math.floor(Math.min(...midis) / 12) * 12
    let high = Math.floor(Math.max(...midis) / 12) * 12 + 11
    if (high - low < 23) high = low + 23
    return { status: 'ok', keys, slashBass, range: { low, high } }
  },
}
