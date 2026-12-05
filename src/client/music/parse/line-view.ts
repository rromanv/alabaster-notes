import { closeBrace } from '../source/lexer'
import { metaExpressions, readTag, tagEnd, type TagView } from './tag'

/**
 * How one working line reads (B1.1 PLAN.md §3.3, §3.4): its directives in order, its chords and
 * annotations, and whether it holds nothing but directives. `parseChart` cross-checks this with
 * the lexer, as it did before B1.1. Imported only by `parse-chart.ts`.
 */
export interface LineView {
  /** A syntax error: an unclosed `[` or `{`, or a directive that fails the tag grammar. */
  readonly error: boolean
  readonly tags: readonly TagView[]
  /** Chord texts, trimmed, without empty ones. */
  readonly chords: readonly string[]
  /** Annotation texts (`[*soft]` → `soft`), without empty ones. */
  readonly annotations: readonly string[]
  /** Whether the line holds at least one directive and nothing else (a bare final `#` aside). */
  readonly onlyTags: boolean
  /** Whether the line holds a `#` comment and nothing else (empty `[]` chords aside). */
  readonly onlyComment: boolean
}

const ERROR: LineView = {
  error: true,
  tags: [],
  chords: [],
  annotations: [],
  onlyTags: false,
  onlyComment: false,
}

export function readLine(text: string): LineView {
  const tags: TagView[] = []
  const chords: string[] = []
  const annotations: string[] = []
  const expressions = metaExpressions(text)
  let other = false
  let comment = false
  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (char === '#') {
      // A bare `#` at the end of the line is dropped (§12 AM3); anything after it is a comment.
      comment = i < text.length - 1
      break
    }
    if (char === '\\') {
      // An escape, or a backslash kept as written before any other character (D6).
      other = true
      i += 2
      continue
    }
    if (char === '[') {
      const close = text.indexOf(']', i + 1)
      if (close === -1) return ERROR
      const inner = text.slice(i + 1, close)
      if (inner !== '') {
        other = true
        if (inner.startsWith('*') && inner.length > 1) {
          annotations.push(inner.slice(1))
        } else if (inner.trim() !== '') {
          chords.push(inner.trim())
        }
      }
      i = close + 1
      continue
    }
    if (char === '%' && text[i + 1] === '{') {
      // A meta expression; one that isn't valid is read as text up to its matching brace (D9).
      const end = expressions.get(i) ?? -1
      const close = end === -1 ? closeBrace(text, i + 1) : end
      if (close === -1) return ERROR
      other = true
      i = close
      continue
    }
    if (char === '{') {
      const end = tagEnd(text, i, expressions)
      if (end === -1) return ERROR
      const tag = readTag(text.slice(i + 1, end - 1))
      if (tag === null) return ERROR
      tags.push(tag)
      i = end
      continue
    }
    other = true
    i += 1
  }
  return {
    error: false,
    tags,
    chords,
    annotations,
    onlyTags: tags.length > 0 && !other && !comment,
    onlyComment: comment && !other && tags.length === 0,
  }
}
