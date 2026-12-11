import { KEYS } from '@/library/key-options'
import {
  bass,
  formatKey,
  guitar,
  parseKey,
  piano,
  ukulele,
  type DisplayOptions,
  type InstrumentAdapter,
  type InstrumentId,
  type MusicKey,
  type ParsedChart,
  type TransposeRequest,
} from '@/music'

export type { InstrumentId } from '@/music'

const ADAPTERS = {
  guitar,
  ukulele,
  bass,
  piano,
} satisfies Record<InstrumentId, InstrumentAdapter<unknown>>

export function adapterFor(instrument: InstrumentId): InstrumentAdapter<unknown> {
  return ADAPTERS[instrument]
}

export function supportsCapoFor(instrument: InstrumentId): boolean {
  return adapterFor(instrument).supportsCapo
}

export function keysForMode(mode: 'major' | 'minor' | null): readonly string[] {
  if (mode === 'minor') return KEYS.slice(12)
  if (mode === 'major') return KEYS.slice(0, 12)
  return KEYS
}

export interface PerformanceKeyInput {
  readonly parsed: ParsedChart
  readonly instrument: InstrumentId
  readonly entryKeyOverride: string | null
  readonly entryCapoOverride: number | null
  /** `undefined` inherits `entryKeyOverride`; `null` explicitly resets to the chart's original key. */
  readonly sessionKey: string | null | undefined
  readonly sessionSemitones: number
  readonly sessionCapo: number | null
  readonly display: 'chordsAndLyrics' | 'lyricsOnly'
}

export interface ResolvedPerformanceDisplay {
  readonly options: DisplayOptions
  readonly transposeRequest: TransposeRequest | null
  readonly effectiveCapo: number
  readonly capoApplicable: boolean
  readonly openingKey: MusicKey | null
  readonly openingKeyLabel: string | null
  /** Semitone distance from the canonical arrangement (0 => no sounding transposition). */
  readonly soundingSemitones: number
  /** True when a stored keyOverride had a different mode than the chart's current `{key}`. */
  readonly modeMismatchFallback: boolean
  /** True when a stored keyOverride couldn't be applied because the chart has no `{key}`. */
  readonly keylessIgnoredOverride: boolean
}

const CHROMA_BY_LETTER: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
}

function keyChroma(key: MusicKey): number {
  const base = CHROMA_BY_LETTER[key.tonic[0] ?? 'C'] ?? 0
  let offset = 0
  for (const ch of key.tonic.slice(1)) {
    if (ch === '#') offset += 1
    else if (ch === 'b') offset -= 1
  }
  return (((base + offset) % 12) + 12) % 12
}

function semitoneDelta(from: MusicKey, to: MusicKey): number {
  return (((keyChroma(to) - keyChroma(from)) % 12) + 12) % 12
}

/**
 * Resolves pure display options for `layoutChart` (C1 PLAN.md §4, PERF-07, MUS-07).
 * Never mutates the parsed chart, safely handles keyless charts and mode mismatches, and gates
 * capo shape-shifting strictly on the active instrument adapter's `supportsCapo`.
 */
export function resolvePerformanceDisplay(input: PerformanceKeyInput): ResolvedPerformanceDisplay {
  const capoApplicable = supportsCapoFor(input.instrument)
  const rawCapo = input.sessionCapo ?? input.entryCapoOverride ?? 0
  const effectiveCapo = capoApplicable ? Math.min(11, Math.max(0, rawCapo)) : 0

  const openingKey = input.parsed.metadata.key
  const openingKeyLabel = openingKey === null ? null : formatKey(openingKey)
  const wantedKeyRaw = input.sessionKey === undefined ? input.entryKeyOverride : input.sessionKey
  const wantedKey = wantedKeyRaw === null ? null : (parseKey(wantedKeyRaw)?.key ?? null)

  let transposeRequest: TransposeRequest | null = null
  let soundingSemitones = 0
  let modeMismatchFallback = false
  let keylessIgnoredOverride = false

  if (openingKey === null) {
    if (wantedKeyRaw !== null) keylessIgnoredOverride = true
    const steps = ((input.sessionSemitones % 12) + 12) % 12
    soundingSemitones = steps
    if (steps !== 0) transposeRequest = { semitones: steps }
  } else if (wantedKey !== null) {
    if (wantedKey.mode === openingKey.mode) {
      const baseDelta = semitoneDelta(openingKey, wantedKey)
      const total = (((baseDelta + input.sessionSemitones) % 12) + 12) % 12
      soundingSemitones = total
      if (input.sessionSemitones === 0) {
        transposeRequest = { toKey: wantedKey }
      } else if (total !== 0) {
        transposeRequest = { semitones: total }
      }
    } else {
      modeMismatchFallback = true
      const baseDelta = semitoneDelta(openingKey, wantedKey)
      const total = (((baseDelta + input.sessionSemitones) % 12) + 12) % 12
      soundingSemitones = total
      if (total !== 0) transposeRequest = { semitones: total }
    }
  } else {
    const steps = ((input.sessionSemitones % 12) + 12) % 12
    soundingSemitones = steps
    if (steps !== 0) transposeRequest = { semitones: steps }
  }

  const options: DisplayOptions = {
    ...(transposeRequest === null ? {} : { transpose: transposeRequest }),
    capo: effectiveCapo,
    show: input.display,
  }

  return {
    options,
    transposeRequest,
    effectiveCapo,
    capoApplicable,
    openingKey,
    openingKeyLabel,
    soundingSemitones,
    modeMismatchFallback,
    keylessIgnoredOverride,
  }
}
