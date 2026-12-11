import type { InstrumentId } from '../source/instrument-types'
import type { ChordSymbol, MusicKey } from '../types'
import type { CustomChordDefinition } from './guitar/define'

export type UnavailableReason = 'noVoicing' | 'notAChord'

export interface Unavailable {
  readonly status: 'unavailable'
  readonly reason: UnavailableReason
}

export interface InstrumentContext {
  readonly capo: number
  /** The key in effect where the chord sits (after transposition), for shape spelling. */
  readonly regionKey: MusicKey | null
  /** Optional chart-defined `{define}` shapes for guitar lookup (EDT-11). */
  readonly customChords?: readonly CustomChordDefinition[]
}

/**
 * An instrument adapter (PLAN.md §3). Every adapter takes the **sounding** chord; capo-supporting
 * adapters apply the capo themselves, so a caller can never shift a chord twice.
 */
export interface InstrumentAdapter<D> {
  readonly id: InstrumentId
  readonly supportsCapo: boolean
  diagram(sounding: ChordSymbol, context: InstrumentContext): D | Unavailable
}
