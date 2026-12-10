export const MIN_TUNER_FREQ_HZ = 32
export const MAX_TUNER_FREQ_HZ = 1600
export const DEFAULT_REFERENCE_A4_HZ = 440
export const IN_TUNE_CENTS_THRESHOLD = 5

const RMS_SILENCE_THRESHOLD = 0.008
const YIN_THRESHOLD = 0.15
const YIN_FALLBACK_MAX = 0.25

const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const

export interface PitchBounds {
  readonly minFreqHz: number
  readonly maxFreqHz: number
}

export const CHROMATIC_PITCH_BOUNDS: PitchBounds = {
  minFreqHz: MIN_TUNER_FREQ_HZ,
  maxFreqHz: MAX_TUNER_FREQ_HZ,
}

export type PitchDetectionResult =
  | { readonly status: 'silent'; readonly rms: number }
  | { readonly status: 'unstable'; readonly rms: number }
  | {
      readonly status: 'pitch'
      readonly frequencyHz: number
      readonly clarity: number
      readonly rms: number
    }

export interface ChromaticPitch {
  readonly midi: number
  readonly noteName: string
  readonly octave: number
  readonly label: string
  readonly cents: number
  readonly inTune: boolean
  readonly referenceFrequencyHz: number
}

export function recommendedFftSize(sampleRate: number): number {
  return sampleRate > 64_000 ? 8192 : 4096
}

/**
 * Zero-dependency YIN pitch detector (CMNDF valley selection + raw `d(τ)` parabolic interpolation)
 * over an in-memory PCM window. Never retains samples.
 */
export function detectPitch(
  samples: Float32Array,
  sampleRate: number,
  bounds: PitchBounds = CHROMATIC_PITCH_BOUNDS,
): PitchDetectionResult {
  const n = samples.length
  if (n < 256 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { status: 'silent', rms: 0 }
  }

  let mean = 0
  for (let i = 0; i < n; i++) {
    mean += samples[i] ?? 0
  }
  mean /= n

  const centered = new Float32Array(n)
  let energy = 0
  for (let i = 0; i < n; i++) {
    const v = (samples[i] ?? 0) - mean
    centered[i] = v
    energy += v * v
  }
  const rms = Math.sqrt(energy / n)
  if (!Number.isFinite(rms) || rms < RMS_SILENCE_THRESHOLD) {
    return { status: 'silent', rms: Number.isFinite(rms) ? rms : 0 }
  }

  const windowSize = Math.floor(n * 0.375)
  const minFreq = Math.max(20, bounds.minFreqHz)
  const maxFreq = Math.max(minFreq + 1, bounds.maxFreqHz)
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq))
  // Keep +2 headroom so parabolic interpolation can safely index `diff[tau + 1]`.
  const maxLag = Math.min(Math.ceil(sampleRate / minFreq), n - windowSize - 2)
  if (maxLag <= minLag) {
    return { status: 'unstable', rms }
  }

  const limit = maxLag + 1
  const diff = new Float32Array(limit + 1)
  const cmndf = new Float32Array(limit + 1)
  cmndf[0] = 1

  let runningSum = 0
  for (let tau = 1; tau <= limit; tau++) {
    let sum = 0
    for (let j = 0; j < windowSize; j++) {
      const delta = (centered[j] ?? 0) - (centered[j + tau] ?? 0)
      sum += delta * delta
    }
    diff[tau] = sum
    runningSum += sum
    cmndf[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1
  }

  let tauBest = -1
  for (let tau = minLag; tau <= maxLag; tau++) {
    if ((cmndf[tau] ?? 1) < YIN_THRESHOLD) {
      let valley = tau
      while (valley + 1 <= maxLag && (cmndf[valley + 1] ?? 1) < (cmndf[valley] ?? 1)) {
        valley++
      }
      tauBest = valley
      break
    }
  }

  if (tauBest === -1) {
    let minVal = Number.POSITIVE_INFINITY
    let minIdx = -1
    for (let tau = minLag; tau <= maxLag; tau++) {
      const v = cmndf[tau] ?? 1
      if (v < minVal) {
        minVal = v
        minIdx = tau
      }
    }
    if (minIdx === -1 || minVal >= YIN_FALLBACK_MAX) {
      return { status: 'unstable', rms }
    }
    tauBest = minIdx
  }

  // Parabolic interpolation on raw `diff` (YIN paper §2.5) avoids CMNDF normalization bias.
  let tauRefined = tauBest
  if (tauBest > 1 && tauBest < limit) {
    const y0 = diff[tauBest - 1] ?? 0
    const y1 = diff[tauBest] ?? 0
    const y2 = diff[tauBest + 1] ?? 0
    const denom = 2 * (y0 - 2 * y1 + y2)
    if (Math.abs(denom) > 1e-12) {
      const shift = Math.max(-0.5, Math.min(0.5, (y0 - y2) / denom))
      tauRefined = tauBest + shift
    }
  }

  const frequencyHz = sampleRate / tauRefined
  if (!Number.isFinite(frequencyHz) || frequencyHz < minFreq * 0.9 || frequencyHz > maxFreq * 1.1) {
    return { status: 'unstable', rms }
  }

  return {
    status: 'pitch',
    frequencyHz,
    clarity: Math.max(0, Math.min(1, 1 - (cmndf[tauBest] ?? 1))),
    rms,
  }
}

export function frequencyToPitch(
  frequencyHz: number,
  referenceA4Hz: number = DEFAULT_REFERENCE_A4_HZ,
): ChromaticPitch {
  const midiFloat = 69 + 12 * Math.log2(frequencyHz / referenceA4Hz)
  const midi = Math.round(midiFloat)
  const cents = Math.max(-50, Math.min(50, Math.round((midiFloat - midi) * 100)))
  const pitchClass = ((midi % 12) + 12) % 12
  const noteName = NOTE_NAMES[pitchClass] ?? 'A'
  const octave = Math.floor(midi / 12) - 1
  const referenceFrequencyHz = referenceA4Hz * 2 ** ((midi - 69) / 12)
  return {
    midi,
    noteName,
    octave,
    label: `${noteName}${octave}`,
    cents,
    inTune: Math.abs(cents) <= IN_TUNE_CENTS_THRESHOLD,
    referenceFrequencyHz,
  }
}

/**
 * Bounded 5-sample median smoother with a calm hold window so live stage readings stay steady
 * without jittering between plucks.
 */
export class PitchSmoother {
  readonly #windowSize: number
  readonly #holdMs: number
  #samples: number[] = []
  #lastValidFreq: number | null = null
  #lastValidAtMs = 0
  #pendingJumpFreq: number | null = null

  constructor(options?: { readonly windowSize?: number; readonly holdMs?: number }) {
    this.#windowSize = Math.max(1, options?.windowSize ?? 5)
    this.#holdMs = Math.max(0, options?.holdMs ?? 600)
  }

  push(frequencyHz: number | null, nowMs: number): number | null {
    if (frequencyHz !== null && Number.isFinite(frequencyHz) && frequencyHz > 0) {
      // Require two consecutive agreeing frames (> 200 cents away) before flushing history so
      // single-frame octave glitches are ignored while real string changes still snap quickly.
      if (this.#lastValidFreq !== null) {
        const jumpCents = Math.abs(1200 * Math.log2(frequencyHz / this.#lastValidFreq))
        if (jumpCents > 200) {
          if (
            this.#pendingJumpFreq !== null &&
            Math.abs(1200 * Math.log2(frequencyHz / this.#pendingJumpFreq)) <= 200
          ) {
            this.#samples = [this.#pendingJumpFreq]
            this.#pendingJumpFreq = null
          } else {
            this.#pendingJumpFreq = frequencyHz
            return this.#lastValidFreq
          }
        } else {
          this.#pendingJumpFreq = null
        }
      }
      this.#samples.push(frequencyHz)
      if (this.#samples.length > this.#windowSize) {
        this.#samples.shift()
      }
      const sorted = [...this.#samples].sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)] ?? frequencyHz
      this.#lastValidFreq = median
      this.#lastValidAtMs = nowMs
      return median
    }

    this.#pendingJumpFreq = null
    if (this.#lastValidFreq !== null && nowMs - this.#lastValidAtMs <= this.#holdMs) {
      return this.#lastValidFreq
    }
    this.reset()
    return null
  }

  reset(): void {
    this.#samples = []
    this.#lastValidFreq = null
    this.#lastValidAtMs = 0
    this.#pendingJumpFreq = null
  }
}
