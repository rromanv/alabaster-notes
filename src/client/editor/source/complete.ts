import type {
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'

import { lexLine } from '@/music'

import { readChordEntry } from '../chords'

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

export function candidates(lists: CompletionLists): string[] {
  const seen = new Set<string>()
  for (const name of [...lists.suggestions, ...lists.songChords]) {
    if (readChordEntry(name).ok) seen.add(name)
  }
  return [...seen]
}

export function chordCompletions(lists: () => CompletionLists): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos)
    const open = openChordAt(line.text.slice(0, context.pos - line.from))
    if (open === null) return null
    const from = line.from + open.start
    return {
      from,
      validFor: /^[^\]\s{}[]*$/,
      options: candidates(lists()).map((label) => ({
        label,
        type: 'chord',
        apply(view: EditorView, _completion: unknown, start: number, end: number) {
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
