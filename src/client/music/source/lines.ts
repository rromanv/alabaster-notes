import type { LineTerminator, SourceLine } from '../types'

const BREAK = /\r\n|\n|\r/g

/**
 * Splits a source into lines, each keeping its exact terminator (PLAN.md §3.1). N line breaks
 * give N + 1 records (`"a\n"` → 2 lines, `""` → 1), so `joinLines(splitLines(s)) === s` for
 * every string.
 */
export function splitLines(source: string): SourceLine[] {
  const lines: SourceLine[] = []
  let start = 0
  for (const match of source.matchAll(BREAK)) {
    lines.push({
      text: source.slice(start, match.index),
      terminator: match[0] as LineTerminator,
      start,
    })
    start = match.index + match[0].length
  }
  lines.push({ text: source.slice(start), terminator: '', start })
  return lines
}

export function joinLines(lines: readonly SourceLine[]): string {
  return lines.map((line) => line.text + line.terminator).join('')
}
