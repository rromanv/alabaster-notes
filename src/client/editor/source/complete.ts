import type {
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from '@codemirror/autocomplete'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import { lexLine, literalLines } from '@/music'

import { readChordEntry } from '../chords'

import { segmentsOf } from './highlight'

/**
 * Chord autocomplete (B3 PLAN.md §4.3): after an unclosed `[` on the cursor's source line, the
 * palette's suggestions for the key there, then the chords already in the chart, filtered by what
 * was typed. Choosing one adds the `]` when none follows.
 */
export interface CompletionLists {
  readonly suggestions: readonly string[]
  readonly songChords: readonly string[]
}

/**
 * Where the chord being typed starts in `before` (the line up to the cursor), or null: a `[` the
 * lexer reads as opening a chord on the cursor's source line (Sol R7), never an escaped `\[` or
 * one inside a comment, a directive or another bracket.
 */
export function openChordAt(before: string): { start: number; prefix: string } | null {
  const segmentStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1
  const segment = before.slice(segmentStart)
  const open = segment.lastIndexOf('[')
  if (open === -1 || segment.includes(']', open)) return null
  const prefix = segment.slice(open + 1)
  if (prefix.startsWith('*') || /[\s{}]/.test(prefix)) return null
  // Read as if the chord closed at the cursor: only then does the lexer say what that `[` is.
  const opens = lexLine(`${segment}]`)?.some(
    (token) => token.kind === 'chord' && token.start === open,
  )
  return opens === true ? { start: segmentStart + open + 1, prefix } : null
}

/**
 * How far past `cursor` the chord being completed closes: the next `]`, as the lexer pairs them,
 * unless a `[` or a line break comes first (Opus R7), so a `[` typed before another chord stays a
 * new chord. Spaces are part of the chord (Sol R6), and text after its `]` doesn't matter (Sol R7).
 */
export function closingBracket(line: string, cursor: number): number | null {
  const after = line.slice(cursor)
  const close = after.indexOf(']')
  if (close === -1 || /[[\r\n]/.test(after.slice(0, close))) return null
  return close
}

/**
 * Whether `pos` is on a line inside a literal block (a tab or text block), read over the whole
 * chart as highlighting reads it (Sol R8): its brackets are text, never chords.
 */
export function inLiteral(state: EditorState, pos: number): boolean {
  const texts: string[] = []
  let at = -1
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number)
    const segments = segmentsOf(line.text)
    if (pos >= line.from && pos <= line.to) {
      const column = pos - line.from
      at = texts.length + segments.filter((segment) => segment.start <= column).length - 1
    }
    for (const segment of segments) texts.push(segment.text)
  }
  return literalLines(texts).lines.has(at)
}

/** The chord being typed at `pos`: where its name starts, or null (outside one, or literal). */
function chordStart(state: EditorState, pos: number): number | null {
  const line = state.doc.lineAt(pos)
  const open = openChordAt(line.text.slice(0, pos - line.from))
  // The whole chart is read only once a chord is being typed, not on every keystroke (Neon R9).
  if (open === null || inLiteral(state, pos)) return null
  return line.from + open.start
}

export function candidates(lists: CompletionLists): string[] {
  const seen = new Set<string>()
  for (const name of [...lists.suggestions, ...lists.songChords]) {
    if (readChordEntry(name).ok) seen.add(name)
  }
  return [...seen]
}

export function chordCompletions(lists: () => CompletionLists): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const from = chordStart(context.state, context.pos)
    if (from === null) return null
    return {
      from,
      validFor: /^[^\]\s{}[]*$/,
      options: candidates(lists()).map((label) => ({
        label,
        type: 'chord',
        apply(view: EditorView, _completion: unknown, start: number, end: number) {
          // Still a chord being typed where it started: the chart may have changed meanwhile.
          if (chordStart(view.state, end) !== start) return
          // Inside a chord already closed (`[G|7]`), the whole name is replaced and its `]` kept,
          // so nothing of the old chord is left in the lyrics (Sol R5).
          const line = view.state.doc.lineAt(end)
          const close = closingBracket(line.text, end - line.from)
          const to = close === null ? end : end + close
          const insert = close === null ? `${label}]` : label
          view.dispatch({
            changes: { from: start, to, insert },
            selection: { anchor: start + insert.length + (close === null ? 0 : 1) },
            userEvent: 'input.complete',
          })
        },
      })),
    }
  }
}
