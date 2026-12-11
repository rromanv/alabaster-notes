export const MIN_BPM = 20
export const MAX_BPM = 300
export const DEFAULT_BPM = 80

export type TimeSignatureDenominator = 2 | 4 | 8 | 16

export interface TimeSignature {
  readonly numerator: number
  readonly denominator: TimeSignatureDenominator
  /** Felt beats per bar (e.g. 4 for 4/4, 2 for 6/8, 3 for 9/8, 4 for 12/8). */
  readonly beatsPerBar: number
  /** Visual/scheduled pulse steps per bar (equals numerator). */
  readonly stepsPerBar: number
  /** Steps per felt beat (1 for simple meters, 3 for compound 6/8, 9/8, 12/8). */
  readonly subdivisionsPerBeat: 1 | 3
  readonly isCompound: boolean
  readonly label: string
}

export interface ChartTiming {
  readonly bpm: number
  readonly hasChartTempo: boolean
  readonly rawTempo: string | null
  readonly timeSignature: TimeSignature
  readonly hasChartTime: boolean
}

const TEMPO_RE = /^(\d{1,3}(?:\.\d+)?)\s*(?:bpm)?$/i
const TIME_RE = /^(\d{1,2})\s*\/\s*(2|4|8|16)$/

function buildTimeSignature(
  numerator: number,
  denominator: TimeSignatureDenominator,
): TimeSignature {
  const isCompound = denominator === 8 && numerator >= 6 && numerator % 3 === 0
  const subdivisionsPerBeat: 1 | 3 = isCompound ? 3 : 1
  return {
    numerator,
    denominator,
    beatsPerBar: isCompound ? numerator / 3 : numerator,
    stepsPerBar: numerator,
    subdivisionsPerBeat,
    isCompound,
    label: `${numerator}/${denominator}`,
  }
}

export const DEFAULT_TIME_SIGNATURE: TimeSignature = buildTimeSignature(4, 4)

export const STAGE_TIME_SIGNATURES: readonly TimeSignature[] = [
  buildTimeSignature(2, 4),
  buildTimeSignature(3, 4),
  DEFAULT_TIME_SIGNATURE,
  buildTimeSignature(5, 4),
  buildTimeSignature(6, 8),
  buildTimeSignature(9, 8),
  buildTimeSignature(12, 8),
]

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return DEFAULT_BPM
  return Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(bpm)))
}

export function parseTempoBpm(raw: string | null | undefined): number | null {
  if (raw == null) return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const match = TEMPO_RE.exec(trimmed)
  if (match?.[1] === undefined) return null
  const parsed = Math.round(Number(match[1]))
  if (!Number.isFinite(parsed) || parsed < MIN_BPM || parsed > MAX_BPM) return null
  return parsed
}

export function parseTimeSignature(raw: string | null | undefined): TimeSignature | null {
  if (raw == null) return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (trimmed === 'C' || trimmed === 'c') return DEFAULT_TIME_SIGNATURE
  const match = TIME_RE.exec(trimmed)
  if (match?.[1] === undefined || match[2] === undefined) return null
  const numerator = Number(match[1])
  if (!Number.isInteger(numerator) || numerator < 1 || numerator > 16) return null
  const denominator = Number(match[2]) as TimeSignatureDenominator
  return buildTimeSignature(numerator, denominator)
}

export function resolveChartTiming(header: {
  readonly tempo: string | null
  readonly time: string | null
}): ChartTiming {
  const rawTempo = header.tempo?.trim() || null
  const parsedBpm = parseTempoBpm(rawTempo)
  const parsedTime = parseTimeSignature(header.time)
  return {
    bpm: parsedBpm ?? DEFAULT_BPM,
    hasChartTempo: parsedBpm !== null,
    rawTempo,
    timeSignature: parsedTime ?? DEFAULT_TIME_SIGNATURE,
    hasChartTime: parsedTime !== null,
  }
}

export type StepAccent = 'downbeat' | 'secondary' | 'beat'

export function stepAccentOf(sig: TimeSignature, stepIndex: number): StepAccent {
  if (stepIndex === 0) return 'downbeat'
  if (sig.isCompound && stepIndex % 3 === 0) return 'secondary'
  return 'beat'
}

export function stepDurationSeconds(bpm: number, sig: TimeSignature): number {
  return 60 / clampBpm(bpm) / sig.subdivisionsPerBeat
}
