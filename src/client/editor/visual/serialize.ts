import type { Node as PMNode } from '@tiptap/pm/model'

import { BOM } from './project'

/**
 * Visual document → text (B3 PLAN.md §3.3), and the mapping between ProseMirror positions and
 * offsets in that text. A lyric is its text as stored plus `[inner]` for each chord; a locked line
 * is its raw text. Every block but the last is followed by its terminator, or the chart's.
 */
export function lyricText(node: PMNode): string {
  let text = ''
  node.forEach((child) => {
    text += child.isText ? (child.text ?? '') : `[${String(child.attrs.inner)}]`
  })
  return text
}

export function blockText(node: PMNode): string {
  return node.type.name === 'kept' ? String(node.attrs.raw) : lyricText(node)
}

/** The terminator after block `index` as it is written: none after the last block. */
export function effectiveEol(doc: PMNode, index: number): string {
  if (index === doc.childCount - 1) return ''
  const own = String(doc.child(index).attrs.eol ?? '')
  return own === '' ? String(doc.attrs.eol) : own
}

export function docText(doc: PMNode): string {
  let text = doc.attrs.bom === true ? BOM : ''
  doc.forEach((node, _offset, index) => {
    text += blockText(node) + effectiveEol(doc, index)
  })
  return text
}

/** The source offset of a document position. */
export function offsetAt(doc: PMNode, pos: number): number {
  let offset = doc.attrs.bom === true ? 1 : 0
  let start = 0
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index)
    const end = start + node.nodeSize
    if (pos < end || index === doc.childCount - 1) {
      if (node.type.name === 'kept') return pos <= start ? offset : offset + blockText(node).length
      // A lyric's content starts one position in; a chord is one position and `[inner]` in text.
      let at = start + 1
      let chars = offset
      for (let child = 0; child < node.childCount; child += 1) {
        const inline = node.child(child)
        if (pos <= at) return chars
        if (inline.isText) {
          const width = inline.text?.length ?? 0
          if (pos < at + width) return chars + (pos - at)
          at += width
          chars += width
        } else {
          at += 1
          chars += String(inline.attrs.inner).length + 2
        }
      }
      return chars
    }
    offset += blockText(node).length + effectiveEol(doc, index).length
    start = end
  }
  return offset
}

/** The document position nearest a source offset; inside a chord's `[…]` means after it. */
export function positionAt(doc: PMNode, sourceOffset: number): number {
  let offset = doc.attrs.bom === true ? 1 : 0
  let start = 0
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index)
    const length = blockText(node).length
    if (sourceOffset <= offset + length || index === doc.childCount - 1) {
      if (node.type.name === 'kept') return sourceOffset <= offset ? start : start + node.nodeSize
      let at = start + 1
      let chars = offset
      for (let child = 0; child < node.childCount; child += 1) {
        const inline = node.child(child)
        if (inline.isText) {
          const width = inline.text?.length ?? 0
          if (sourceOffset <= chars + width) return at + Math.max(0, sourceOffset - chars)
          at += width
          chars += width
        } else {
          const width = String(inline.attrs.inner).length + 2
          if (sourceOffset <= chars) return at
          if (sourceOffset < chars + width) return at + 1
          at += 1
          chars += width
        }
      }
      return at
    }
    offset += length + effectiveEol(doc, index).length
    start += node.nodeSize
  }
  return start
}

/** The source line a block starts on. */
export function lineOfBlock(doc: PMNode, blockIndex: number): number {
  let line = 0
  for (let index = 0; index < blockIndex && index < doc.childCount; index += 1) {
    line += blockText(doc.child(index)).split(/\r\n|\r|\n/).length
  }
  return line
}
