import {
  CHROMATIC_PITCH_BOUNDS,
  DEFAULT_REFERENCE_A4_HZ,
  IN_TUNE_CENTS_THRESHOLD,
  frequencyToPitch,
  type PitchBounds,
} from './pitch-detector'

export const TUNER_PRESET_IDS = ['chromatic', 'guitar', 'bass', 'ukulele', 'violin'] as const
export type TunerPresetId = (typeof TUNER_PRESET_IDS)[number]

export interface TunerStringTarget {
  readonly id: string
  readonly stringNumber: number
  readonly noteName: string
  readonly octave: number
  readonly label: string
  readonly midi: number
  readonly frequencyHz: number
}

export interface TunerPreset {
  readonly id: TunerPresetId
  readonly bounds: PitchBounds
  readonly strings: readonly TunerStringTarget[]
}

export type TuningDirection = 'flat' | 'in-tune' | 'sharp'

export interface TunerEvaluation {
  readonly noteName: string
  readonly octave: number
  readonly noteLabel: string
  readonly frequencyHz: number
  readonly targetString: TunerStringTarget | null
  readonly cents: number
  readonly gaugeCents: number
  readonly direction: TuningDirection
}

function makeString(
  id: string,
  stringNumber: number,
  noteName: string,
  octave: number,
  midi: number,
  referenceA4Hz: number = DEFAULT_REFERENCE_A4_HZ,
): TunerStringTarget {
  return {
    id,
    stringNumber,
    noteName,
    octave,
    label: `${noteName}${octave}`,
    midi,
    frequencyHz: referenceA4Hz * 2 ** ((midi - 69) / 12),
  }
}

export const TUNER_PRESETS: Readonly<Record<TunerPresetId, TunerPreset>> = {
  chromatic: {
    id: 'chromatic',
    bounds: CHROMATIC_PITCH_BOUNDS,
    strings: [],
  },
  guitar: {
    id: 'guitar',
    bounds: { minFreqHz: 55, maxFreqHz: 520 },
    strings: [
      makeString('E2', 6, 'E', 2, 40),
      makeString('A2', 5, 'A', 2, 45),
      makeString('D3', 4, 'D', 3, 50),
      makeString('G3', 3, 'G', 3, 55),
      makeString('B3', 2, 'B', 3, 59),
      makeString('E4', 1, 'E', 4, 64),
    ],
  },
  bass: {
    id: 'bass',
    bounds: { minFreqHz: 32, maxFreqHz: 170 },
    strings: [
      makeString('E1', 4, 'E', 1, 28),
      makeString('A1', 3, 'A', 1, 33),
      makeString('D2', 2, 'D', 2, 38),
      makeString('G2', 1, 'G', 2, 43),
    ],
  },
  ukulele: {
    id: 'ukulele',
    bounds: { minFreqHz: 170, maxFreqHz: 680 },
    strings: [
      makeString('G4', 4, 'G', 4, 67),
      makeString('C4', 3, 'C', 4, 60),
      makeString('E4', 2, 'E', 4, 64),
      makeString('A4', 1, 'A', 4, 69),
    ],
  },
  violin: {
    id: 'violin',
    bounds: { minFreqHz: 130, maxFreqHz: 1050 },
    strings: [
      makeString('G3', 4, 'G', 3, 55),
      makeString('D4', 3, 'D', 4, 62),
      makeString('A4', 2, 'A', 4, 69),
      makeString('E5', 1, 'E', 5, 76),
    ],
  },
}

export function tunerPresetOf(id: TunerPresetId): TunerPreset {
  return TUNER_PRESETS[id]
}

export function evaluateTunerReading(
  frequencyHz: number,
  presetId: TunerPresetId,
  lockedStringId: string | null = null,
  referenceA4Hz: number = DEFAULT_REFERENCE_A4_HZ,
): TunerEvaluation {
  const preset = TUNER_PRESETS[presetId]
  if (preset.strings.length === 0) {
    const pitch = frequencyToPitch(frequencyHz, referenceA4Hz)
    const direction: TuningDirection = pitch.inTune ? 'in-tune' : pitch.cents < 0 ? 'flat' : 'sharp'
    return {
      noteName: pitch.noteName,
      octave: pitch.octave,
      noteLabel: pitch.label,
      frequencyHz,
      targetString: null,
      cents: pitch.cents,
      gaugeCents: Math.max(-50, Math.min(50, pitch.cents)),
      direction,
    }
  }

  const refScale = referenceA4Hz / DEFAULT_REFERENCE_A4_HZ
  let target: TunerStringTarget | undefined =
    lockedStringId === null ? undefined : preset.strings.find((item) => item.id === lockedStringId)

  if (target === undefined) {
    let bestDist = Number.POSITIVE_INFINITY
    for (const candidate of preset.strings) {
      const dist = Math.abs(1200 * Math.log2(frequencyHz / (candidate.frequencyHz * refScale)))
      if (dist < bestDist) {
        bestDist = dist
        target = candidate
      }
    }
  }

  const chosen = target ?? preset.strings[0]
  if (chosen === undefined) {
    const pitch = frequencyToPitch(frequencyHz, referenceA4Hz)
    return {
      noteName: pitch.noteName,
      octave: pitch.octave,
      noteLabel: pitch.label,
      frequencyHz,
      targetString: null,
      cents: pitch.cents,
      gaugeCents: Math.max(-50, Math.min(50, pitch.cents)),
      direction: pitch.inTune ? 'in-tune' : pitch.cents < 0 ? 'flat' : 'sharp',
    }
  }

  const scaledFreq = chosen.frequencyHz * refScale
  const resolvedTarget = refScale === 1 ? chosen : { ...chosen, frequencyHz: scaledFreq }
  const rawCents = Math.round(1200 * Math.log2(frequencyHz / scaledFreq))
  const direction: TuningDirection =
    Math.abs(rawCents) <= IN_TUNE_CENTS_THRESHOLD ? 'in-tune' : rawCents < 0 ? 'flat' : 'sharp'

  return {
    noteName: chosen.noteName,
    octave: chosen.octave,
    noteLabel: chosen.label,
    frequencyHz,
    targetString: resolvedTarget,
    cents: rawCents,
    gaugeCents: Math.max(-50, Math.min(50, rawCents)),
    direction,
  }
}
