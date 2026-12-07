import { Node } from '@tiptap/core'
import type { JSONContent } from '@tiptap/core'

import type { Projection } from './project'
import { chordView, keptView } from './views'

/**
 * The visual editor's nodes (B3 PLAN.md §3.1). `lyric` is declared before `kept`, so it is the
 * block ProseMirror creates by default (§18 AM13). Nothing renders HTML from the chart: text is
 * text, and chord labels and locked lines are drawn by their node views with `textContent`.
 */
export const ChartDoc = Node.create({
  name: 'doc',
  topNode: true,
  content: 'block+',
  addAttributes() {
    return { bom: { default: false }, eol: { default: '\n' } }
  },
})

export const ChartText = Node.create({ name: 'text', group: 'inline' })

export const Lyric = Node.create({
  name: 'lyric',
  group: 'block',
  content: '(text | chord)*',
  whitespace: 'pre',
  marks: '',
  addAttributes() {
    return { eol: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'p.ce-lyric' }]
  },
  renderHTML() {
    return ['p', { class: 'ce-lyric' }, 0]
  },
})

export const Kept = Node.create({
  name: 'kept',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      raw: { default: '' },
      eol: { default: '' },
      role: { default: 'custom' },
      label: { default: null },
      kind: { default: null },
      key: { default: '' },
      unclosed: { default: false },
    }
  },
  renderHTML() {
    return ['div', { class: 'ce-kept' }]
  },
  addNodeView() {
    return ({ node }) => keptView(node)
  },
})

export const Chord = Node.create({
  name: 'chord',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { inner: { default: '' } }
  },
  renderHTML() {
    return ['span', { class: 'ce-chord' }]
  },
  addNodeView() {
    return ({ node }) => chordView(node)
  },
})

export const CHART_NODES = [ChartDoc, Lyric, Kept, Chord, ChartText] as const

let keys = 0
/** A key for a locked node, unique in this window; the guard tracks locked nodes by it. */
export function nextKey(): string {
  keys += 1
  return `k${keys}`
}

/** A projection as Tiptap content: JSON only, never a string (§2.4, §18 AM12). */
export function toContent(projection: Projection): JSONContent {
  return {
    type: 'doc',
    attrs: { bom: projection.bom, eol: projection.eol },
    content: projection.blocks.map(blockContent),
  }
}

export function blockContent(block: Projection['blocks'][number]): JSONContent {
  if (block.type === 'kept') {
    return {
      type: 'kept',
      attrs: {
        raw: block.raw,
        eol: block.eol,
        role: block.role,
        label: block.label,
        kind: block.kind,
        key: nextKey(),
        unclosed: block.unclosed === true,
      },
    }
  }
  const content: JSONContent[] = []
  for (const inline of block.content) {
    if (inline.type === 'chord') content.push({ type: 'chord', attrs: { inner: inline.inner } })
    else if (inline.text !== '') content.push({ type: 'text', text: inline.text })
  }
  return { type: 'lyric', attrs: { eol: block.eol }, ...(content.length > 0 ? { content } : {}) }
}
