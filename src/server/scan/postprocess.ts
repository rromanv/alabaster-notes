const EMPTY_METADATA_RE = /^\{[a-z_]+:\s*\}$/i
const SINGLE_CHORD_LINE_RE = /^\s*\[([^\[\]\s]+)\]\s*$/
const SECTION_OPEN_RE = /^\{(start_of_([a-z_]+)|sov|soc|sob)(?::\s*(.*?))?\s*\}$/i
const SECTION_CLOSE_RE = /^\{(end_of_([a-z_]+)|eov|eoc|eob)\s*\}$/i
const DIRECTIVE_LINE_RE = /^\{.*\}$/
const CHORD_ONLY_LINE_RE = /^(?:\[[^\[\]]+\]\s*)+$/
const NON_CHORD_SINGLE_TOKEN_RE =
  /^(?:x\d+|\d+x|bis|fine|coda|segno|d\.?s\.?|d\.?c\.?|verse\d*|verso\d*|chorus\d*|coro\d*|estribillo\d*|refrain\d*|bridge\d*|puente\d*|pre-?chorus\d*|pre-?coro\d*|intro|outro|final|ending|tag|interlude|interludio|instrumental|solo)$/i
const CHORD_LIKE_TOKEN_RE =
  /^(?:[A-G]|Do|Re|Mi|Fa|Sol|La|Si)[#b♯♭]?(?:maj|min|m|dim|aug|sus|add|alt|no|M|\d|[#b♯♭+\-°øΔ])*(?:\/(?:[A-G]|Do|Re|Mi|Fa|Sol|La|Si)[#b♯♭]?)?$/i

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:[a-z0-9_-]+)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  if (fenced !== null && fenced[1] !== undefined) return fenced[1]
  // Handle partial opening or closing fences if model truncated or added stray backticks.
  const lines = trimmed.split(/\r?\n/)
  if (lines[0] !== undefined && /^```(?:[a-z0-9_-]+)?[ \t]*$/i.test(lines[0])) {
    lines.shift()
  }
  const last = lines[lines.length - 1]
  if (last !== undefined && /^```[ \t]*$/.test(last)) {
    lines.pop()
  }
  return lines.join('\n')
}

function targetSectionKind(label: string): 'bridge' | 'chorus' | null {
  const clean = label.trim()
  if (/^(?:bridge|puente)(?:\s*\d+)?$/i.test(clean)) return 'bridge'
  if (/^(?:chorus|coro|estribillo|refrain)(?:\s*\d+)?$/i.test(clean)) return 'chorus'
  return null
}

function normalizeSectionDirectives(lines: readonly string[]): string[] {
  const stack: { original: string; normalized: string }[] = []
  const out: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    const openMatch = SECTION_OPEN_RE.exec(trimmed)
    if (openMatch !== null) {
      const token = (openMatch[1] ?? '').toLowerCase()
      const kind =
        openMatch[2]?.toLowerCase() ??
        (token === 'sov' ? 'verse' : token === 'soc' ? 'chorus' : 'bridge')
      const label = (openMatch[3] ?? '').trim()
      const override = label !== '' ? targetSectionKind(label) : null
      if (override !== null && override !== kind) {
        stack.push({ original: kind, normalized: override })
        out.push(`{start_of_${override}: ${label}}`)
        continue
      }
      stack.push({ original: kind, normalized: kind })
      out.push(line)
      continue
    }

    const closeMatch = SECTION_CLOSE_RE.exec(trimmed)
    if (closeMatch !== null) {
      const token = (closeMatch[1] ?? '').toLowerCase()
      const kind =
        closeMatch[2]?.toLowerCase() ??
        (token === 'eov' ? 'verse' : token === 'eoc' ? 'chorus' : 'bridge')
      const top = stack[stack.length - 1]
      if (top !== undefined && top.original === kind) {
        stack.pop()
        if (top.normalized !== kind) {
          out.push(`{end_of_${top.normalized}}`)
          continue
        }
      }
      out.push(line)
      continue
    }

    out.push(line)
  }

  return out
}

function isSingleChordLine(line: string): string | null {
  const match = SINGLE_CHORD_LINE_RE.exec(line)
  if (match === null) return null
  const chord = (match[1] ?? '').trim()
  if (chord === '' || NON_CHORD_SINGLE_TOKEN_RE.test(chord)) return null
  if (!CHORD_LIKE_TOKEN_RE.test(chord)) return null
  return chord
}

function isPlainLyricLine(line: string | undefined): line is string {
  if (line === undefined) return false
  const trimmed = line.trim()
  if (trimmed === '') return false
  if (DIRECTIVE_LINE_RE.test(trimmed)) return false
  if (trimmed.includes('[')) return false
  return true
}

function foldSingleChordLines(lines: readonly string[]): string[] {
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    const next = lines[i + 1]
    const chord = isSingleChordLine(line)
    if (chord !== null && isPlainLyricLine(next)) {
      out.push(`[${chord}]${next.trimStart()}`)
      i += 2
      continue
    }
    out.push(line)
    i += 1
  }
  return out
}

function collapseLyricSpacing(line: string): string {
  const trimmed = line.trim()
  if (trimmed === '' || DIRECTIVE_LINE_RE.test(trimmed) || CHORD_ONLY_LINE_RE.test(trimmed)) {
    return trimmed
  }
  // Collapse runs of 2+ horizontal spaces/tabs inside lyric lines (preserving single spaces).
  return trimmed.replace(/[ \t]{2,}/g, ' ')
}

function collapseBlankLines(lines: readonly string[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    if (line === '' && (out.length === 0 || out[out.length - 1] === '')) continue
    out.push(line)
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out
}

/**
 * Deterministic post-processor for Smart Scan ChordPro output.
 * Preserves canonical lyrics/chords verbatim while stripping accidental fences,
 * empty metadata directives, stray single-chord wraps, and layout spacing artifacts.
 */
export function postprocessSmartScan(raw: string): string {
  const stripped = stripCodeFences(raw)
  if (stripped.trim() === '') return ''

  const withoutEmptyMeta = stripped
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => !EMPTY_METADATA_RE.test(line.trim()))

  const normalizedSections = normalizeSectionDirectives(withoutEmptyMeta)
  const folded = foldSingleChordLines(normalizedSections)
  const spaced = folded.map(collapseLyricSpacing)
  return collapseBlankLines(spaced).join('\n').trim()
}
