import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { replaceWith } from './commands'
import { project } from './project'
import { docText, offsetAt } from './serialize'
import { canonicalOfDoc, canonicalOfProjection } from './structure'

/**
 * Clipboard and drop (B3 PLAN.md §3.6). ProseMirror reads HTML before its own paste props run, so
 * these handlers take the DOM events first: only `text/plain` is read, pasted text is read as a
 * chart reads it, and copying gives the selection's ChordPro text.
 */
export type ClipboardRefusal = 'plainOnly' | 'syntax' | 'locked'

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

/**
 * Inserts `text` over the selection when the result reads back the same everywhere outside the
 * lines it touched; otherwise nothing changes (`syntax`).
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
  const insert = text.replace(/\r\n|\r|\n/g, String(doc.attrs.eol))
  const next = source.slice(0, start) + insert + source.slice(end)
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
    const text = docText(doc).slice(offsetAt(doc, from), offsetAt(doc, to))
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
      if (editor === null) return true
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
      view.dispatch(view.state.tr.deleteSelection())
      return true
    },
    drop(view: EditorView, event: DragEvent): boolean {
      event.preventDefault()
      const editor = options.editor()
      const text = event.dataTransfer?.getData('text/plain') ?? ''
      if (editor === null || text === '') {
        if (text === '' && (event.dataTransfer?.types.length ?? 0) > 0)
          options.onRefuse('plainOnly')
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
