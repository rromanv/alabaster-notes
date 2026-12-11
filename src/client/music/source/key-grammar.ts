/**
 * How a `{key}` value is written: `G`, `Bb`, `F#m`, `Ebmin`, `A minor`, `D major` (B1 PLAN.md
 * §3.4). Dependency-free, so import review can check a key without loading the engine.
 */
export const KEY_VALUE = /^([A-G][#b♯♭]?)(\s*(?:m|min|minor|-)|\s*(?:maj|major))?$/

export function isKeyValue(value: string): boolean {
  return KEY_VALUE.test(value)
}

const SOLFEGE_TO_LETTER: Readonly<Record<string, string>> = {
  do: 'C',
  re: 'D',
  mi: 'E',
  fa: 'F',
  sol: 'G',
  la: 'A',
  si: 'B',
}

const SOLFEGE_KEY_RE =
  /^(do|re|mi|fa|sol|la|si)(?:([#b♯♭])|\s+(sostenido|bemol))?(?:\s*(min|minor|menor|maj|major|mayor|-|[mM]))?$/i

/**
 * Normalizes a Latin/Solfège key string (`Sol`, `Lam`, `Si bemol`, `Fa sostenido menor`, `Do#m`,
 * `Re mayor`) to canonical ASCII English (`G`, `Am`, `Bb`, `F#m`, `C#m`, `D`), or returns `null`.
 */
export function normalizeSolfegeKey(raw: string): string | null {
  const trimmed = raw.trim()
  const match = SOLFEGE_KEY_RE.exec(trimmed)
  if (match === null) return null
  const syllable = (match[1] ?? '').toLowerCase()
  const letter = SOLFEGE_TO_LETTER[syllable]
  if (letter === undefined) return null

  const symAcc = match[2] ?? ''
  const wordAcc = (match[3] ?? '').toLowerCase()
  let accidental = ''
  if (symAcc === '#' || symAcc === '♯' || wordAcc === 'sostenido') accidental = '#'
  else if (symAcc === 'b' || symAcc === '♭' || wordAcc === 'bemol') accidental = 'b'

  const rawMode = match[4] ?? ''
  let minor = false
  if (rawMode === 'm') {
    minor = true
  } else if (rawMode === 'M') {
    minor = false
  } else {
    const lowerMode = rawMode.toLowerCase()
    minor =
      lowerMode === 'min' || lowerMode === 'minor' || lowerMode === 'menor' || lowerMode === '-'
  }

  return `${letter}${accidental}${minor ? 'm' : ''}`
}
