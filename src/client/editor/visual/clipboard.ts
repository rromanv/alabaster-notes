import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { lexLine, literalLines, MAX_CHART_CHARS, splitLines } from '@/music'

import { replaceWith } from './commands'
import { BOM, project } from './project'
import { docText, offsetAt } from './serialize'
import { canonicalOfDoc, canonicalOfProjection } from './structure'

/**
 * Clipboard and drop (B3 PLAN.md §3.6). ProseMirror reads HTML before its own paste props run, so
 * these handlers take the DOM events first: only `text/plain` is read, pasted text is read as a
 * chart reads it, and copying gives the selection's ChordPro text.
 */
export type ClipboardRefusal = 'plainOnly' | 'syntax' | 'locked' | 'pasteBreaks' | 'tooLong'

export interface ClipboardOptions {
  editor(): Editor | null
  onRefuse(reason: ClipboardRefusal): void
}

function touchesLocked(view: EditorView, from: number, to: number): boolean {
  let locked = false
  view.state.doc.nodesBetween(from, to, (node) => {
    if (node.type.name === 'kept') locked = true
    return !locked
  })
  return locked
}

/** Whether a pasted line is lyrics: text, chords and cues only. */
function isLyric(line: string): boolean {
  const tokens = lexLine(line)
  return (
    tokens !== null &&
    tokens.every((token) => token.kind !== 'directive' && token.kind !== 'comment')
  )
}

const isBreak = (char: string | undefined): boolean => char === '\n' || char === '\r'

/** Whether `insert` between `before` and `after` makes a `\r` and a `\n` meet as one break. */
export function joinsBreaks(
  before: string | undefined,
  insert: string,
  after: string | undefined,
): boolean {
  if (insert === '') return false
  return (before === '\r' && insert.startsWith('\n')) || (insert.endsWith('\r') && after === '\n')
}

/**
 * Text with line breaks, directives or comments splits the line at the cursor and goes in as its
 * own lines (§3.6; Sol R1, R2): pasting `{c: Softly}` or two lyric lines between two words never
 * glues the words onto them. A single line of lyrics, chords and cues pastes inline, as typed.
 */
export function onOwnLines(
  source: string,
  start: number,
  end: number,
  insert: string,
  eol: string,
): string {
  const lines = insert.split(eol)
  const first = lines[0] ?? ''
  const last = lines[lines.length - 1] ?? ''
  const lineStart = start === 0 || isBreak(source[start - 1]) || source[start - 1] === BOM
  const lineEnd = end === source.length || isBreak(source[end])
  const ownLines = lines.length > 1 || !isLyric(first)
  const before = ownLines && !lineStart && first !== '' ? eol : ''
  const after = ownLines && !lineEnd && last !== '' ? eol : ''
  return before + insert + after
}

/**
 * Whether text the paste left alone on the lines it touched (before `start`, after `end`) reads as
 * part of a literal block in `next`, where the kept text after it starts at `kept`.
 */
function locksUnselected(
  source: string,
  start: number,
  end: number,
  next: string,
  kept: number,
): boolean {
  const lines = splitLines(next)
  const literal = literalLines(lines.map((line) => line.text)).lines
  const lineOf = (offset: number): number =>
    lines.findIndex((line) => offset >= line.start && offset < line.start + line.text.length)
  const before = start > 0 && !isBreak(source[start - 1]) && source[start - 1] !== BOM
  const after = end < source.length && !isBreak(source[end])
  return (before && literal.has(lineOf(start - 1))) || (after && literal.has(lineOf(kept)))
}

/** The source line holding `offset`. */
function lineAt(source: string, offset: number): { start: number; text: string } | undefined {
  return splitLines(source).find(
    (line) => offset >= line.start && offset <= line.start + line.text.length,
  )
}
/** What the lexer reads in `[from, to)` of `line` besides plain text, placed from `from`. */
function marksIn(line: string, from: number, to: number): string[] | null {
  const tokens = lexLine(line)
  if (tokens === null) return null
  return tokens
    .filter((token) => token.kind !== 'text' && token.end > from && token.start < to)
    .map((token) => `${token.kind}@${token.start - from}:${line.slice(token.start, token.end)}`)
}
/**
 * Whether the text left alone on the lines a paste touched reads as it did: the same chords,
 * annotations, directives and comments, so an escape is never split or added there (Sol R11).
 */
function keepsBoundaries(
  source: string,
  start: number,
  end: number,
  next: string,
  kept: number,
): boolean {
  const first = lineAt(source, start)
  const nextFirst = lineAt(next, Math.max(start - 1, 0))
  const before = first === undefined ? 0 : start - first.start
  if (first !== undefined && nextFirst !== undefined && before > 0) {
    const was = marksIn(first.text, 0, before)
    const now = marksIn(nextFirst.text, 0, before)
    if (JSON.stringify(was) !== JSON.stringify(now)) return false
  }
  const last = lineAt(source, end)
  const nextLast = lineAt(next, kept)
  if (last !== undefined && nextLast !== undefined && end < last.start + last.text.length) {
    const from = end - last.start
    const was = marksIn(last.text, from, last.text.length)
    const now = marksIn(nextLast.text, kept - nextLast.start, nextLast.text.length)
    if (JSON.stringify(was) !== JSON.stringify(now)) return false
  }
  return true
}

/**
 * Inserts `text` over the selection when the result reads back the same everywhere outside the
 * lines it touched, and leaves what it didn't select on those lines as it was; otherwise nothing
 * changes (`syntax`).
 */
export function pasteText(editor: Editor, text: string): ClipboardRefusal | null {
  const view = editor.view
  const { state } = view
  const doc = state.doc
  const { from, to } = state.selection
  if (touchesLocked(view, from, to)) return 'locked'
  const source = docText(doc)
  const start = offsetAt(doc, from)
  const end = offsetAt(doc, to)
  const eol = String(doc.attrs.eol)
  // A BOM belongs to the chart alone (§3.2): a pasted one is dropped, so a chart keeps its own,
  // with or without one, whatever it's pasted from (Sol R4, R5).
  const plain = text.startsWith(BOM) ? text.slice(1) : text
  const insert = onOwnLines(source, start, end, plain.replace(/\r\n|\r|\n/g, eol), eol)
  const next = source.slice(0, start) + insert + source.slice(end)
  if (next.length > MAX_CHART_CHARS) return 'tooLong'
  // Pasted breaks never join a stray `\r` and a `\n` beside them into one (Sol R3).
  if (joinsBreaks(source[start - 1], insert, source[end])) return 'pasteBreaks'
  const projection = project(next)
  if (projection === null) return 'syntax'
  const before = canonicalOfDoc(doc)
  const after = canonicalOfProjection(projection)
  const firstBlock = doc.resolve(from).index(0)
  const lastBlock = doc.resolve(to).index(0)
  // Entry 0 is the BOM; block i is entry i + 1.
  const prefix = before.slice(0, firstBlock + 1)
  const suffix = before.slice(lastBlock + 2)
  const same =
    after.length >= prefix.length + suffix.length &&
    prefix.every((entry, index) => after[index] === entry) &&
    suffix.every((entry, index) => after[after.length - suffix.length + index] === entry)
  if (!same) return 'syntax'
  // Nor does the unselected rest of the lines it touches turn into a literal block (Sol R10), or
  // read differently: an escape or a chord there stays as it was (Sol R11).
  const kept = start + insert.length
  if (locksUnselected(source, start, end, next, kept)) return 'syntax'
  if (!keepsBoundaries(source, start, end, next, kept)) return 'syntax'
  replaceWith(editor, projection, {
    cursor: start + insert.length,
    fromSession: false,
    paste: true,
  })
  return null
}

export function clipboardHandlers(options: ClipboardOptions) {
  const copySelection = (view: EditorView, event: ClipboardEvent): boolean => {
    const { from, to } = view.state.selection
    if (from === to || event.clipboardData === null) return false
    event.preventDefault()
    const doc = view.state.doc
    const source = docText(doc)
    const start = offsetAt(doc, from)
    const end = offsetAt(doc, to)
    // The whole chart is copied with its BOM; any part of it without (Sol R4).
    const whole = start === (doc.attrs.bom === true ? 1 : 0) && end === source.length
    const text = source.slice(whole ? 0 : start, end)
    event.clipboardData.clearData()
    event.clipboardData.setData('text/plain', text)
    return true
  }
  return {
    paste(_view: EditorView, event: ClipboardEvent): boolean {
      event.preventDefault()
      const editor = options.editor()
      const data = event.clipboardData
      const text = data?.getData('text/plain') ?? ''
      // Read-only (a switch in progress): nothing goes in.
      if (editor === null || !editor.isEditable) return true
      if (text === '') {
        if (data !== null && data.types.length > 0) options.onRefuse('plainOnly')
        return true
      }
      const refusal = pasteText(editor, text)
      if (refusal !== null) options.onRefuse(refusal)
      return true
    },
    copy(view: EditorView, event: ClipboardEvent): boolean {
      return copySelection(view, event)
    },
    cut(view: EditorView, event: ClipboardEvent): boolean {
      if (!copySelection(view, event)) return false
      if (view.editable) view.dispatch(view.state.tr.deleteSelection())
      return true
    },
    drop(view: EditorView, event: DragEvent): boolean {
      event.preventDefault()
      const editor = options.editor()
      const text = event.dataTransfer?.getData('text/plain') ?? ''
      if (editor === null || !editor.isEditable) return true
      if (text === '') {
        if ((event.dataTransfer?.types.length ?? 0) > 0) options.onRefuse('plainOnly')
        return true
      }
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
      if (at !== null) {
        view.dispatch(
          view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))),
        )
      }
      const refusal = pasteText(editor, text)
      if (refusal !== null) options.onRefuse(refusal)
      return true
    },
    // Nothing is dragged out of the editor: chords and lines move with the keyboard and palette.
    dragstart(_view: EditorView, event: DragEvent): boolean {
      event.preventDefault()
      return true
    },
  }
}
