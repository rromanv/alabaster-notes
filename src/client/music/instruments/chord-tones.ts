import type { QualityFamily } from '../types'

/**
 * Chord-tone rules per diagram family (PLAN.md §7.1). Every voicing must contain the essential
 * tones and nothing outside essential ∪ optional (plus a slash bass). Intervals are Tonal names.
 */
export interface ToneRule {
  readonly essential: readonly string[]
  readonly optional: readonly string[]
}

export const TONE_RULES: Readonly<Record<QualityFamily, ToneRule>> = {
  maj: { essential: ['1P', '3M'], optional: ['5P'] },
  m: { essential: ['1P', '3m'], optional: ['5P'] },
  '5': { essential: ['1P', '5P'], optional: [] },
  sus2: { essential: ['1P', '2M', '5P'], optional: [] },
  sus4: { essential: ['1P', '4P', '5P'], optional: [] },
  '7': { essential: ['1P', '3M', '7m'], optional: ['5P'] },
  maj7: { essential: ['1P', '3M', '7M'], optional: ['5P'] },
  m7: { essential: ['1P', '3m', '7m'], optional: ['5P'] },
  '7sus4': { essential: ['1P', '4P', '7m'], optional: ['5P'] },
  '6': { essential: ['1P', '3M', '6M'], optional: ['5P'] },
  m6: { essential: ['1P', '3m', '6M'], optional: ['5P'] },
  add9: { essential: ['1P', '3M', '9M'], optional: ['5P'] },
  '9': { essential: ['1P', '3M', '7m', '9M'], optional: ['5P'] },
  m7b5: { essential: ['1P', '3m', '5d', '7m'], optional: [] },
  dim: { essential: ['1P', '3m', '5d'], optional: [] },
  dim7: { essential: ['1P', '3m', '5d', '7d'], optional: [] },
  aug: { essential: ['1P', '3M', '5A'], optional: [] },
}
