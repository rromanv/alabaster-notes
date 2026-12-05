import type { LineTerminator, SourceLine } from '../types'

const BREAK = /\r\n|\n|\r/g

/**
 * Splits a source into lines, each keeping its exact terminator (PLAN.md §3.1). N line breaks
 * give N + 1 records, so `joinLines(splitLines(s)) === s` for every string, and the count
 * matches ChordSheetJS's (`"a\n"` → 2 lines, `""` → 1).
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

const BOM = '\uFEFF'

/**
 * The parser's working copy: `\n` line breaks, no leading BOM, and lone directive lines without
 * their indent (ChordSheetJS splits an indented `{end_of_tab}`; PR Round 2). The source is never
 * changed.
 */
export function workingText(lines: readonly SourceLine[], blanked: ReadonlySet<number>): string {
  return lines
    .map((line, index) => {
      if (blanked.has(index)) return ''
      const text = index === 0 && line.text.startsWith(BOM) ? line.text.slice(1) : line.text
      return /^\s+\{[^{}]*\}\s*$/.test(text) ? text.trim() : text
    })
    .join('\n')
}
