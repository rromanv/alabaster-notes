/**
 * Light-safe instrument identifiers and capo capability metadata (MUS-07, MUS-11).
 * Kept dependency-free so `@/music/light` and light screens never pull the full music engine.
 */
export const INSTRUMENTS = ['guitar', 'ukulele', 'bass', 'piano'] as const

export type InstrumentId = (typeof INSTRUMENTS)[number]

export function isInstrumentId(value: unknown): value is InstrumentId {
  return typeof value === 'string' && (INSTRUMENTS as readonly string[]).includes(value)
}

/** Guitar and ukulele support capos; bass and piano always display sounding harmony. */
export function instrumentSupportsCapo(instrument: InstrumentId): boolean {
  return instrument === 'guitar' || instrument === 'ukulele'
}
