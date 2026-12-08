import type { EditorState } from '@codemirror/state'

import { lexLine, literalLines, splitLines } from '@/music'

import { toOffset } from './offsets'

/**
 * What the Source cursor is on, for the palette (B3 PLAN.md §6.2): a chord when it sits inside
 * `[…]`, a place to insert when it's in lyric text, and otherwise nothing (inside a directive, a
 * comment or a literal block). Offsets are in the text, not CodeMirror positions.
 */
export type SourceContext =
  | { readonly kind: 'cursor'; readonly line: number; readonly offset: number }
  | {
      readonly kind: 'chord'
      readonly line: number
      readonly inner: string
      /** The chord's `[…]` span in the text. */
      readonly from: number
      readonly to: number
    }
  | { readonly kind: 'locked'; readonly line: number }

export function sourceContextAt(text: string, offset: number): SourceContext {
  const lines = splitLines(text)
  let index = lines.length - 1
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]
    if (line !== undefined && offset <= line.start + line.text.length) {
      index = at
      break
    }
  }
  const line = lines[index]
  if (line === undefined) return { kind: 'locked', line: 0 }
  if (literalLines(lines.map((entry) => entry.text)).lines.has(index)) {
    return { kind: 'locked', line: index }
  }
  const column = offset - line.start
  const tokens = lexLine(line.text)
  if (tokens === null) return { kind: 'locked', line: index }
  for (const token of tokens) {
    if (column <= token.start || column >= token.end) continue
    if (token.kind === 'chord' || token.kind === 'annotation') {
      return {
        kind: 'chord',
        line: index,
        inner: line.text.slice(token.start + 1, token.end - 1),
        from: line.start + token.start,
        to: line.start + token.end,
      }
    }
    if (token.kind === 'directive' || token.kind === 'comment')
      return { kind: 'locked', line: index }
  }
  const comment = tokens.find((token) => token.kind === 'comment')
  if (comment !== undefined && column >= comment.start) return { kind: 'locked', line: index }
  const onlyDirectives =
    tokens.length > 0 &&
    tokens.every(
      (token) => token.kind === 'directive' || (token.kind === 'text' && token.text.trim() === ''),
    )
  if (onlyDirectives && tokens.some((token) => token.kind === 'directive')) {
    return { kind: 'locked', line: index }
  }
  return { kind: 'cursor', line: index, offset }
}

export function contextOfState(state: EditorState, eol: string): SourceContext {
  const head = state.selection.main.head
  return sourceContextAt(state.sliceDoc(), toOffset(state.doc, head, eol))
}
