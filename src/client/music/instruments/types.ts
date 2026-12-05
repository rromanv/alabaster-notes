import type { ChordSymbol, MusicKey } from '../types'

export type UnavailableReason = 'noVoicing' | 'notAChord'

export interface Unavailable {
  readonly status: 'unavailable'
  readonly reason: UnavailableReason
}

export interface InstrumentContext {
  readonly capo: number
  /** The key in effect where the chord sits (after transposition), for shape spelling. */
  readonly regionKey: MusicKey | null
}

/**
 * An instrument adapter (PLAN.md §7). Every adapter takes the **sounding** chord; guitar applies
 * the capo itself, so a caller can never shift a chord twice.
 */
export interface InstrumentAdapter<D> {
  readonly id: 'guitar' | 'piano'
  readonly supportsCapo: boolean
  diagram(sounding: ChordSymbol, context: InstrumentContext): D | Unavailable
}
