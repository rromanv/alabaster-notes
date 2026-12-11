import { KEY_VALUE } from './key-grammar'

export const NOTATION_SYSTEMS = ['english', 'solfege', 'german', 'nashville', 'roman'] as const

export type NotationSystem = (typeof NOTATION_SYSTEMS)[number]

export function isNotationSystem(value: unknown): value is NotationSystem {
  return typeof value === 'string' && (NOTATION_SYSTEMS as readonly string[]).includes(value)
}

const SOLFEGE_BY_LETTER: Readonly<Record<string, string>> = {
  C: 'Do',
  D: 'Re',
  E: 'Mi',
  F: 'Fa',
  G: 'Sol',
  A: 'La',
  B: 'Si',
}

/**
 * Formats an English key string (`G`, `Bb`, `F#m`, `A minor`) for display in the chosen notation
 * system without importing Tonal or the full chart parser. Key-relative systems (`nashville`,
 * `roman`) keep the tonic pitch name so the musician knows which key equals `1` / `I`.
 */
export function formatKeyLabelInNotation(englishKey: string, notation: NotationSystem): string {
  const trimmed = englishKey.trim()
  if (notation === 'english' || notation === 'nashville' || notation === 'roman') {
    return trimmed
  }
  const match = KEY_VALUE.exec(trimmed)
  const rawTonic = match?.[1]
  if (match === null || rawTonic === undefined) return trimmed
  const quality = (match[2] ?? '').trim().toLowerCase()
  const isMinor = quality === 'm' || quality === 'min' || quality === 'minor' || quality === '-'
  const suffix = isMinor ? 'm' : ''
  const letter = rawTonic[0] ?? ''
  const accidental = rawTonic.slice(1)

  if (notation === 'solfege') {
    const syllable = SOLFEGE_BY_LETTER[letter]
    return syllable === undefined ? trimmed : `${syllable}${accidental}${suffix}`
  }

  // German (`H`): B natural → H, Bb → B, B# → H#; other letters stay unchanged.
  if (letter === 'B') {
    if (accidental === '') return `H${suffix}`
    if (accidental === 'b' || accidental === '♭') return `B${suffix}`
    if (accidental === '#' || accidental === '♯') return `H${accidental}${suffix}`
  }
  return `${rawTonic}${suffix}`
}
