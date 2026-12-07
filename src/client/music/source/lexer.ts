/**
 * A small ChordPro line lexer (PLAN.md §3.2). It gives every bracket and brace span exact UTF-16
 * offsets, so the source can be rewritten byte for byte (§6). Its chord list is cross-checked
 * against the line reader (`parse/line-view.ts`) for every lyric line.
 */

export type LexToken =
  | { readonly kind: 'text'; readonly text: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'chord'
      /** Inner text, trimmed. */
      readonly raw: string
      readonly rawStart: number
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: 'annotation'
      readonly text: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: 'directive'
      readonly inner: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: 'comment'
      readonly text: string
      readonly start: number
      readonly end: number
    }

/** Index just past the `}` matching the `{` at `open`, allowing nested `%{…}`; -1 if unclosed. */
export function closeBrace(line: string, open: number): number {
  let depth = 0
  for (let i = open; i < line.length; i += 1) {
    const char = line[i]
    if (char === '\\') {
      i += 1
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** Tokenises one line, or returns `null` when a `[` or `{` is never closed. */
export function lexLine(line: string): LexToken[] | null {
  const tokens: LexToken[] = []
  let textStart = 0
  let i = 0
  const flushText = (end: number): void => {
    if (end > textStart) {
      tokens.push({ kind: 'text', text: line.slice(textStart, end), start: textStart, end })
    }
  }
  while (i < line.length) {
    const char = line[i]
    if (char === '\\') {
      i += 2
      continue
    }
    if (char === '[') {
      const close = line.indexOf(']', i + 1)
      if (close === -1) return null
      flushText(i)
      const inner = line.slice(i + 1, close)
      if (inner.startsWith('*')) {
        tokens.push({ kind: 'annotation', text: inner.slice(1), start: i, end: close + 1 })
      } else {
        const lead = inner.length - inner.trimStart().length
        tokens.push({
          kind: 'chord',
          raw: inner.trim(),
          rawStart: i + 1 + lead,
          start: i,
          end: close + 1,
        })
      }
      i = close + 1
      textStart = i
      continue
    }
    if (char === '#') {
      // An unescaped `#` starts a comment, as the line reader reads it (PR Round 3): its brackets
      // are never chords, and the text stays exactly as typed.
      flushText(i)
      tokens.push({ kind: 'comment', text: line.slice(i), start: i, end: line.length })
      return tokens
    }
    if (char === '%' && line[i + 1] === '{') {
      // A meta expression (`%{artist}`): shown exactly as typed, so it stays text.
      const close = closeBrace(line, i + 1)
      if (close === -1) return null
      i = close
      continue
    }
    if (char === '{') {
      const close = closeBrace(line, i)
      if (close === -1) return null
      flushText(i)
      tokens.push({ kind: 'directive', inner: line.slice(i + 1, close - 1), start: i, end: close })
      i = close
      textStart = i
      continue
    }
    i += 1
  }
  flushText(line.length)
  return tokens
}

/** Whether every `[` and `{` on the line is closed (PLAN.md §3.2, §17 AM1). */
export function isBalanced(line: string): boolean {
  return lexLine(line) !== null
}

export interface DirectiveSpan {
  /** Lower-cased name as written (`soc`, `title-es`, `meta`). */
  readonly name: string
  /** For `{meta: name value}`, the inner name; otherwise `null`. */
  readonly metaName: string | null
  readonly value: string
  /** Value span, relative to the line. */
  readonly valueStart: number
  readonly valueEnd: number
}

const NAME = /^\s*([A-Za-z0-9_!-]+)/

/** Reads a directive's name and the exact span of its value (§17 AM8). */
export function readDirective(inner: string, innerStart: number): DirectiveSpan {
  const nameMatch = NAME.exec(inner)
  const name = (nameMatch?.[1] ?? '').toLowerCase()
  let cursor = nameMatch?.[0].length ?? 0
  const colon = /^\s*:/.exec(inner.slice(cursor))
  if (colon !== null) cursor += colon[0].length
  let metaName: string | null = null
  if (name === 'meta') {
    const metaMatch = NAME.exec(inner.slice(cursor))
    if (metaMatch !== null) {
      metaName = (metaMatch[1] ?? '').toLowerCase()
      cursor += metaMatch[0].length
      const metaColon = /^\s*:/.exec(inner.slice(cursor))
      if (metaColon !== null) cursor += metaColon[0].length
    }
  }
  const rest = inner.slice(cursor)
  const lead = rest.length - rest.trimStart().length
  const value = rest.trim()
  const valueStart = innerStart + cursor + lead
  return { name, metaName, value, valueStart, valueEnd: valueStart + value.length }
}

const LITERAL_KINDS = 'tab|grid|abc|ly|textblock|svg'
const SELECTOR = '(?:-[A-Za-z0-9_!-]+)?'
const LITERAL_START = new RegExp(
  `^\\s*\\{\\s*(?:start_of_(${LITERAL_KINDS})|(sot|sog))${SELECTOR}\\s*(?:[:}\\s]|$)`,
  'i',
)
const LITERAL_END = new RegExp(
  `^\\s*\\{\\s*(?:end_of_(${LITERAL_KINDS})|(eot|eog))${SELECTOR}\\s*(?:[:}\\s]|$)`,
  'i',
)
const SHORT: Readonly<Record<string, string>> = { sot: 'tab', sog: 'grid', eot: 'tab', eog: 'grid' }

function kindOf(match: RegExpExecArray): string {
  const short = match[2]?.toLowerCase()
  return (match[1] ?? (short === undefined ? '' : (SHORT[short] ?? ''))).toLowerCase()
}

export interface LiteralBlocks {
  /** Lines inside literal blocks. */
  readonly lines: ReadonlySet<number>
  /** End lines missing their `}`, with the closer the parser should see instead. */
  readonly brokenEnds: ReadonlyMap<number, string>
  /** Whether a block is still open at the end of the chart. */
  readonly unclosed: boolean
  /** Each block, from its opening line to its end line (`null` while still open at the end). */
  readonly ranges: readonly { readonly start: number; readonly end: number | null }[]
}

/**
 * Lines inside literal blocks (`tab`, `grid`, `abc`, `ly`, `textblock`, `svg`), found from the
 * source alone (PR Rounds 1–3): a block closes only on its own kind of end, selectors allowed;
 * an end line missing its `}` still closes it (and is reported as broken); an opener that is
 * itself unbalanced opens nothing.
 */
export function literalLines(lines: readonly string[]): LiteralBlocks {
  const inside = new Set<number>()
  const brokenEnds = new Map<number, string>()
  const ranges: { start: number; end: number | null }[] = []
  let open: string | null = null
  for (const [index, line] of lines.entries()) {
    if (open !== null) {
      const end = LITERAL_END.exec(line)
      if (end !== null && kindOf(end) === open) {
        if (!isBalanced(line)) brokenEnds.set(index, `{end_of_${open}}`)
        open = null
        const last = ranges.at(-1)
        if (last !== undefined) last.end = index
      } else {
        inside.add(index)
      }
      continue
    }
    const start = LITERAL_START.exec(line)
    if (start !== null && isBalanced(line)) {
      open = kindOf(start)
      ranges.push({ start: index, end: null })
    }
  }
  return { lines: inside, brokenEnds, unclosed: open !== null, ranges }
}
