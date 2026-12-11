export interface EntityCleanupResult {
  readonly text: string
  readonly count: number
  readonly firstLine: number | null
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  bull: '•',
  middot: '·',
  aacute: 'á',
  Aacute: 'Á',
  eacute: 'é',
  Eacute: 'É',
  iacute: 'í',
  Iacute: 'Í',
  oacute: 'ó',
  Oacute: 'Ó',
  uacute: 'ú',
  Uacute: 'Ú',
  ntilde: 'ñ',
  Ntilde: 'Ñ',
  uuml: 'ü',
  Uuml: 'Ü',
  ccedil: 'ç',
  Ccedil: 'Ç',
  iquest: '¿',
  iexcl: '¡',
  sharp: '♯',
  flat: '♭',
  natur: '♮',
}

// HTML5 Windows-1252 C1 replacement table for numeric references 0x80–0x9F.
const WIN1252_C1: Readonly<Record<number, number>> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
}

// Leave ChordPro structural brackets undecoded so numeric entities never synthesize syntax.
const FORBIDDEN_NUMERIC_CHARS = new Set<number>([0x5b, 0x5d, 0x7b, 0x7d])

const ENTITY_RE = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,15}));/g

function decodeNumericCodePoint(rawCode: number): string | null {
  if (!Number.isFinite(rawCode) || rawCode < 0x20 || rawCode === 0x7f || rawCode > 0x10ffff) {
    return null
  }
  if (rawCode >= 0xd800 && rawCode <= 0xdfff) return null
  if (FORBIDDEN_NUMERIC_CHARS.has(rawCode)) return null
  if (rawCode === 0xa0) return ' '
  if (rawCode >= 0x80 && rawCode <= 0x9f) {
    const mapped = WIN1252_C1[rawCode]
    return mapped === undefined ? null : String.fromCodePoint(mapped)
  }
  return String.fromCodePoint(rawCode)
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0x0a) {
      line += 1
    } else if (code === 0x0d) {
      line += 1
      if (i + 1 < offset && text.charCodeAt(i + 1) === 0x0a) i += 1
    }
  }
  return line
}

/** Single-pass, zero-DOM HTML entity cleanup. Returns the original string untouched when clean. */
export function cleanupHtmlEntities(text: string): EntityCleanupResult {
  if (!text.includes('&')) return { text, count: 0, firstLine: null }
  let count = 0
  let firstOffset = -1

  const cleaned = text.replace(
    ENTITY_RE,
    (
      match: string,
      dec: string | undefined,
      hex: string | undefined,
      named: string | undefined,
      offset: number,
    ): string => {
      let decoded: string | null = null
      if (dec !== undefined) {
        decoded = decodeNumericCodePoint(Number.parseInt(dec, 10))
      } else if (hex !== undefined) {
        decoded = decodeNumericCodePoint(Number.parseInt(hex, 16))
      } else if (named !== undefined) {
        decoded = NAMED_ENTITIES[named] ?? null
      }
      if (decoded === null) return match
      if (decoded === '#') {
        let i = offset - 1
        while (i >= 0 && (text[i] === ' ' || text[i] === '\t')) i -= 1
        if (i < 0 || text[i] === '\n' || text[i] === '\r') return match
      }
      if (firstOffset === -1) firstOffset = offset
      count += 1
      return decoded
    },
  )

  if (count === 0) return { text, count: 0, firstLine: null }
  return { text: cleaned, count, firstLine: lineNumberAt(text, firstOffset) }
}
