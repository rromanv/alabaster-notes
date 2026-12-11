import { autocompletion } from '@codemirror/autocomplete'
import { defaultKeymap, insertNewline } from '@codemirror/commands'
import { linter, type Diagnostic } from '@codemirror/lint'
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'

import { parseChart } from '@/music'

import { diffText } from '../history'
import type { StepKind } from '../history'

import { chordCompletions, type CompletionLists } from './complete'
import { contextOfState, type SourceContext } from './context'
import { chordProHighlight } from './highlight'
import { chartProblems } from './lint'
import { lineEndingFilter, sessionChange, toOffset, toPos } from './offsets'
import { sourceTheme } from './theme'

/**
 * The Source editor (B3 PLAN.md §4): CodeMirror 6 with the chart's own line ending, B1's lexer for
 * highlighting, the parser for validation and the palette's lists for autocomplete. It has no
 * history of its own; undo and redo belong to the session (§8).
 */
export interface SourceHandlers {
  onChange(text: string, kind: StepKind): void
  onContext(context: SourceContext): void
  onUndo(): unknown
  onRedo(): unknown
  onSave(): void
  /** An edit was refused because it would join two line breaks into one (§18 AM3). */
  onRefuse?(): void
  completions(): CompletionLists
}

export interface SourceOptions {
  readonly parent: HTMLElement
  readonly root: ShadowRoot
  readonly text: string
  readonly eol: string
  readonly label: string
  readonly handlers: SourceHandlers
}

const COMMAND_EVENTS = [
  'input.complete',
  'input.chord',
  'delete.chord',
  'input.paste',
  'input.drop',
]

export interface SourceEditor {
  readonly view: EditorView
  readonly eol: string
  /** The session's text changed: show it, with the cursor at a source offset if given. */
  replace(text: string, cursor: number | null): void
  /** Writes a palette change: `insert` over the text span `[from, to)`. */
  edit(from: number, to: number, insert: string, cursorAt: number): void
  /** Inserts or wraps a snippet at the active selection in one undoable transaction. */
  insertSnippet(before: string, after?: string, opts?: { readonly block?: boolean }): void
  setReadOnly(readOnly: boolean): void
  focusOffset(offset: number): void
  destroy(): void
}

/** Each line issue, placed by its offset in the text through the offset map (§4.3, §18 AM10). */
export function diagnosticsOf(state: EditorState, eol: string): Diagnostic[] {
  return chartProblems(parseChart(state.sliceDoc())).flatMap((problem) => {
    if (problem.from === null || problem.to === null) return []
    const from = toPos(state.doc, problem.from, eol)
    const to = Math.max(toPos(state.doc, problem.to, eol), from)
    return [{ from, to, severity: problem.severity, message: problem.message }]
  })
}

export function createSourceEditor(options: SourceOptions): SourceEditor {
  const { eol, handlers } = options
  const readOnly = new Compartment()
  const diagnostics = linter((view) => diagnosticsOf(view.state, eol), { delay: 300 })
  const extensions: Extension[] = [
    EditorState.lineSeparator.of(eol),
    // Read-only means no edit from the musician at all (Sol R8): CodeMirror's own commands, Enter
    // and Shift+Enter among them, don't all check. The session's own changes still go through.
    EditorState.transactionFilter.of((tr) =>
      tr.docChanged && tr.startState.readOnly && tr.annotation(sessionChange) !== true ? [] : tr,
    ),
    lineEndingFilter(eol, () => handlers.onRefuse?.()),
    Prec.high(
      keymap.of([
        // A plain newline: CodeMirror's default Enter also deletes whitespace after the cursor,
        // which in a mixed chart can be a line ending (§18 AM3).
        { key: 'Enter', run: insertNewline, shift: insertNewline },
        { key: 'Mod-z', run: () => (handlers.onUndo(), true), preventDefault: true },
        { key: 'Shift-Mod-z', run: () => (handlers.onRedo(), true), preventDefault: true },
        { key: 'Mod-y', run: () => (handlers.onRedo(), true), preventDefault: true },
        { key: 'Mod-s', run: () => (handlers.onSave(), true), preventDefault: true },
      ]),
    ),
    keymap.of(defaultKeymap),
    lineNumbers(),
    highlightSpecialChars(),
    drawSelection(),
    EditorView.lineWrapping,
    chordProHighlight,
    diagnostics,
    autocompletion({ override: [chordCompletions(() => handlers.completions())] }),
    EditorView.contentAttributes.of({ 'aria-label': options.label, 'aria-multiline': 'true' }),
    EditorView.domEventHandlers({
      beforeinput(event) {
        if (event.inputType === 'historyUndo') {
          event.preventDefault()
          handlers.onUndo()
          return true
        }
        if (event.inputType === 'historyRedo') {
          event.preventDefault()
          handlers.onRedo()
          return true
        }
        return false
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const fromSession = update.transactions.some((tr) => tr.annotation(sessionChange) === true)
        if (!fromSession) {
          const command = update.transactions.some((tr) =>
            COMMAND_EVENTS.some((event) => tr.isUserEvent(event)),
          )
          handlers.onChange(update.state.sliceDoc(), command ? 'command' : 'typing')
        }
      }
      if (update.docChanged || update.selectionSet || update.focusChanged) {
        handlers.onContext(contextOfState(update.state, eol))
      }
    }),
    readOnly.of(EditorState.readOnly.of(false)),
    sourceTheme,
  ]
  const view = new EditorView({
    parent: options.parent,
    root: options.root,
    state: EditorState.create({ doc: options.text, extensions }),
  })

  /** A text span as CodeMirror positions, never splitting a `\r\n` separator. */
  const range = (from: number, to: number): { from: number; to: number } => ({
    from: toPos(view.state.doc, from, eol),
    to: toPos(view.state.doc, to, eol),
  })

  return {
    view,
    eol,
    replace(text, cursor) {
      const current = view.state.sliceDoc()
      const change = diffText(current, text)
      if (change === null) return
      // Widen the change past a `\r` before it and a `\n` after it, so neither end falls inside
      // a separator and a pair the change completes is read as one (Sol R1).
      let from = change.from
      let end = change.from + change.removed.length
      if (eol.length > 1) {
        if (from > 0 && current[from - 1] === '\r') from -= 1
        if (end < current.length && current[end] === '\n') end += 1
      }
      const inserted = text.slice(from, text.length - (current.length - end))
      const span = range(from, end)
      const anchor = cursor === null ? null : cursor
      view.dispatch({
        changes: { from: span.from, to: span.to, insert: inserted },
        annotations: sessionChange.of(true),
      })
      if (anchor !== null) {
        view.dispatch({
          selection: { anchor: toPos(view.state.doc, anchor, eol) },
          scrollIntoView: true,
          annotations: sessionChange.of(true),
        })
      }
    },
    edit(from, to, insert, cursorAt) {
      const span = range(from, to)
      view.dispatch({
        changes: { from: span.from, to: span.to, insert },
        userEvent: insert === '' ? 'delete.chord' : 'input.chord',
      })
      view.dispatch({
        selection: { anchor: toPos(view.state.doc, cursorAt, eol) },
        scrollIntoView: true,
      })
      view.focus()
    },
    insertSnippet(before, after = '', opts) {
      if (view.state.readOnly) return
      const docText = view.state.sliceDoc()
      const sel = view.state.selection.main
      const bomEnd = docText.startsWith('\uFEFF') ? 1 : 0
      const fromOffset = Math.max(bomEnd, toOffset(view.state.doc, sel.from, eol))
      const toOffsetEnd = Math.max(fromOffset, toOffset(view.state.doc, sel.to, eol))
      const normBefore = before.replace(/\n/g, eol)
      const normAfter = after.replace(/\n/g, eol)
      let fullBefore = normBefore
      let fullAfter = normAfter
      if (opts?.block === true) {
        const prevChar = fromOffset > bomEnd ? docText[fromOffset - 1] : undefined
        if (prevChar !== undefined && prevChar !== '\n' && prevChar !== '\r') {
          fullBefore = eol + fullBefore
        }
        const nextChar = toOffsetEnd < docText.length ? docText[toOffsetEnd] : undefined
        if (nextChar !== undefined && nextChar !== '\n' && nextChar !== '\r') {
          fullAfter = fullAfter + eol
        }
      }
      const span = range(fromOffset, toOffsetEnd)
      const cmLen = (segment: string): number =>
        eol.length <= 1
          ? segment.length
          : segment
              .split(eol)
              .reduce((sum, part, idx) => sum + part.length + (idx === 0 ? 0 : 1), 0)

      if (span.from === span.to) {
        const insert = fullBefore + fullAfter
        if (insert === '') {
          view.focus()
          return
        }
        view.dispatch({
          changes: { from: span.from, insert },
          selection: { anchor: span.from + cmLen(fullBefore) },
          scrollIntoView: true,
          userEvent: 'input.chord',
        })
        view.focus()
        return
      }

      const specs: { from: number; insert: string }[] = []
      if (fullBefore !== '') specs.push({ from: span.from, insert: fullBefore })
      if (fullAfter !== '') specs.push({ from: span.to, insert: fullAfter })
      if (specs.length === 0) {
        view.focus()
        return
      }
      const changeSet = view.state.changes(specs)
      view.dispatch({
        changes: changeSet,
        selection: { anchor: changeSet.mapPos(span.to, 1) },
        scrollIntoView: true,
        userEvent: 'input.chord',
      })
      view.focus()
    },
    setReadOnly(value) {
      view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(value)) })
    },
    focusOffset(offset) {
      view.dispatch({
        selection: { anchor: toPos(view.state.doc, offset, eol) },
        scrollIntoView: true,
      })
      view.focus()
    },
    destroy() {
      view.destroy()
    },
  }
}

/** The text offset of the cursor (for tests and the palette). */
export function cursorOffset(editor: SourceEditor): number {
  return toOffset(editor.view.state.doc, editor.view.state.selection.main.head, editor.eol)
}
