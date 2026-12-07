import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, TextSelection, type EditorState } from '@tiptap/pm/state'

import { APP, COMMAND, FROM_SESSION, PASTE } from './meta'
import type { Projection } from './project'
import { blockContent } from './schema'
import { lineOfBlock, positionAt } from './serialize'
import { canonicalOfDoc, canonicalOfProjection } from './structure'

/**
 * Every change the visual editor makes on purpose (B3 PLAN.md §3.5), and the only place that
 * builds document content (§2.4): from projections and chord JSON, never from a string.
 */
export type VisualContext =
  | { readonly kind: 'cursor'; readonly line: number }
  | { readonly kind: 'chord'; readonly inner: string; readonly pos: number; readonly line: number }
  | { readonly kind: 'locked'; readonly role: string; readonly line: number }
  | { readonly kind: 'none' }

/** What the cursor is on, for the palette (§6.2, §18 AM8). */
export function contextOf(state: EditorState): VisualContext {
  const { selection, doc } = state
  if (selection instanceof NodeSelection) {
    const node = selection.node
    const line = lineOfBlock(doc, selection.$from.index(0))
    if (node.type.name === 'chord') {
      return { kind: 'chord', inner: String(node.attrs.inner), pos: selection.from, line }
    }
    if (node.type.name === 'kept') return { kind: 'locked', role: String(node.attrs.role), line }
    return { kind: 'none' }
  }
  const { $from, from, to } = selection
  if ($from.depth < 1) return { kind: 'none' }
  const block = $from.node(1)
  const line = lineOfBlock(doc, $from.index(0))
  if (block.type.name !== 'lyric') return { kind: 'none' }
  // Shift+Arrow across exactly one chord selects it, as a tap does.
  if (to === from + 1) {
    const only = doc.nodeAt(from)
    if (only?.type.name === 'chord') {
      return { kind: 'chord', inner: String(only.attrs.inner), pos: from, line }
    }
  }
  return { kind: 'cursor', line }
}

function chordNode(state: EditorState, inner: string): PMNode {
  const type = state.schema.nodes.chord
  if (type === undefined) throw new Error('The chart schema has no chord node.')
  return type.create({ inner })
}

/** Inserts a chord at the cursor (or after a selected range, never over it). */
export function insertChord(editor: Editor, inner: string): boolean {
  const { state } = editor
  const { selection } = state
  if (!(selection instanceof TextSelection) || selection.$from.parent.type.name !== 'lyric')
    return false
  const at = selection.to
  const tr = state.tr.insert(at, chordNode(state, inner)).setMeta(COMMAND, true)
  tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView()
  editor.view.dispatch(tr)
  return editor.state.doc !== state.doc
}

/** Whether `pos` holds a chord, and the one expected when given (the palette's, Sol R2). */
function chordAt(editor: Editor, pos: number, expected: string | undefined): boolean {
  const node = editor.state.doc.nodeAt(pos)
  if (node?.type.name !== 'chord') return false
  return expected === undefined || String(node.attrs.inner) === expected
}

export function replaceChord(
  editor: Editor,
  pos: number,
  inner: string,
  expected?: string,
  caretAfter = false,
): boolean {
  const { state } = editor
  if (!chordAt(editor, pos, expected)) return false
  const tr = state.tr.setNodeMarkup(pos, undefined, { inner }).setMeta(COMMAND, true)
  const selection = caretAfter
    ? TextSelection.create(tr.doc, pos + 1)
    : NodeSelection.create(tr.doc, pos)
  tr.setSelection(selection).scrollIntoView()
  editor.view.dispatch(tr)
  return editor.state.doc !== state.doc
}

export function removeChord(editor: Editor, pos: number, expected?: string): boolean {
  const { state } = editor
  if (!chordAt(editor, pos, expected)) return false
  const tr = state.tr.delete(pos, pos + 1).setMeta(COMMAND, true)
  tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView()
  editor.view.dispatch(tr)
  return editor.state.doc !== state.doc
}

/** Positions of block `index`'s start and end in `doc`. */
function blockSpan(doc: PMNode, from: number, to: number): { start: number; end: number } {
  let start = 0
  for (let index = 0; index < from; index += 1) start += doc.child(index).nodeSize
  let end = start
  for (let index = from; index < to; index += 1) end += doc.child(index).nodeSize
  return { start, end }
}

function headingOf(attrs: { readonly label?: unknown; readonly kind?: unknown }): string {
  return JSON.stringify([attrs.label ?? null, attrs.kind ?? null])
}

export interface ReplaceOptions {
  /** Source offset to put the cursor at, or `null` to leave it where it maps to. */
  readonly cursor: number | null
  /** Set for the session's own changes, so they aren't reported back to it. */
  readonly fromSession: boolean
  readonly paste?: boolean
}

/**
 * Shows a new projection, replacing only the blocks that differ (B3 PLAN.md §8): unchanged
 * locked lines keep their keys.
 */
export function replaceWith(editor: Editor, projection: Projection, options: ReplaceOptions): void {
  const { state } = editor
  const doc = state.doc
  const was = canonicalOfDoc(doc).slice(1)
  const now = canonicalOfProjection(projection).slice(1)
  let from = 0
  while (from < was.length && from < now.length && was[from] === now[from]) from += 1
  let tail = 0
  while (
    tail < was.length - from &&
    tail < now.length - from &&
    was[was.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    tail += 1
  }
  const tr = state.tr
  if (doc.attrs.bom !== projection.bom) tr.setDocAttribute('bom', projection.bom)
  if (doc.attrs.eol !== projection.eol) tr.setDocAttribute('eol', projection.eol)
  const oldEnd = was.length - tail
  const newEnd = now.length - tail
  // A locked line outside the change whose heading comes from another line (a renamed section's
  // end) is updated in place: same line, same key (§18 AM6; Sol R4, R5). Sizes don't change, so
  // the positions used below still hold.
  doc.forEach((node, offset, index) => {
    const target = index < from ? index : index >= oldEnd ? index - oldEnd + newEnd : -1
    const block = target === -1 ? undefined : projection.blocks[target]
    if (node.type.name !== 'kept' || block?.type !== 'kept') return
    if (headingOf(node.attrs) === headingOf(block)) return
    tr.setNodeMarkup(offset, undefined, { ...node.attrs, label: block.label, kind: block.kind })
  })
  if (from < oldEnd || from < newEnd) {
    const { start, end } = blockSpan(doc, from, oldEnd)
    const nodes = projection.blocks
      .slice(from, newEnd)
      .map((block) => state.schema.nodeFromJSON(blockContent(block)))
    tr.replaceWith(start, end, nodes)
  }
  if (options.cursor !== null) {
    const pos = Math.min(positionAt(tr.doc, options.cursor), tr.doc.content.size)
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
  }
  tr.setMeta(APP, true)
  if (options.fromSession) tr.setMeta(FROM_SESSION, true)
  else tr.setMeta(COMMAND, true)
  if (options.paste === true) tr.setMeta(PASTE, true)
  editor.view.dispatch(tr)
}
