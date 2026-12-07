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

/** Where an unclosed `[` starts its chord in `before` (the line up to the cursor), or null. */
export function openChordAt(before: string): { start: number; prefix: string } | null {
  const segmentStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1
  const segment = before.slice(segmentStart)
  const open = segment.lastIndexOf('[')
  if (open === -1 || segment.includes(']', open)) return null
  const prefix = segment.slice(open + 1)
  if (prefix.startsWith('*') || /[\s{}]/.test(prefix)) return null
  return { start: segmentStart + open + 1, prefix }
}

/**
 * How far past `cursor` the chord the cursor is inside closes, as the lexer reads the source
 * line (spaces and all, Sol R5–R6), or `null` when it isn't one closed chord: a `[` still being
 * typed before another chord reads as one long bracket, so that stays a new chord.
 */
export function closingBracket(line: string, cursor: number): number | null {
  const before = line.slice(0, cursor)
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1
  const breakAfter = line.slice(cursor).search(/[\r\n]/)
  const end = breakAfter === -1 ? line.length : cursor + breakAfter
  const at = cursor - start
  const segment = line.slice(start, end)
  const chord = lexLine(segment)?.find(
    (token) => token.kind === 'chord' && token.start < at && at < token.end,
  )
  if (chord === undefined || segment.slice(chord.start + 1, chord.end - 1).includes('['))
    return null
  return chord.end - 1 - at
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
