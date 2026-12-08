import type { Node as PMNode } from '@tiptap/pm/model'

import type { Inline, Projection } from './project'
import { effectiveEol } from './serialize'

/**
 * Canonical structure (B3 PLAN.md §3.3): two documents are the same when their blocks match by
 * type, by lyric text and chords (adjacent text merged), by locked text and role, and by the
 * terminator each block is followed by. Keys are left out: they only identify locked nodes.
 */
export type Canonical = readonly string[]

export function canonicalOfDoc(doc: PMNode): Canonical {
  const out: string[] = [`bom:${String(doc.attrs.bom === true)}`]
  doc.forEach((node, _offset, index) => {
    const eol = effectiveEol(doc, index)
    out.push(
      node.type.name === 'kept'
        ? JSON.stringify(['kept', node.attrs.raw, node.attrs.role, eol])
        : JSON.stringify(['lyric', runsOfNode(node), eol]),
    )
  })
  return out
}

export function canonicalOfProjection(projection: Projection): Canonical {
  const { blocks } = projection
  const out: string[] = [`bom:${String(projection.bom)}`]
  blocks.forEach((block, index) => {
    const eol = index === blocks.length - 1 ? '' : block.eol === '' ? projection.eol : block.eol
    if (block.type === 'kept') {
      out.push(JSON.stringify(['kept', block.raw, block.role, eol]))
    } else {
      out.push(JSON.stringify(['lyric', runs(block.content), eol]))
    }
  })
  return out
}

/** Text runs (adjacent text merged) and chords, kept apart: `\\` then `[G]` isn't `\\[G]`. */
function runs(content: readonly Inline[]): string[][] {
  const out: string[][] = []
  for (const inline of content) {
    const last = out.at(-1)
    if (inline.type === 'chord') out.push(['c', inline.inner])
    else if (inline.text === '') continue
    else if (last?.[0] === 't') last[1] = (last[1] ?? '') + inline.text
    else out.push(['t', inline.text])
  }
  return out
}

function runsOfNode(node: PMNode): string[][] {
  const content: Inline[] = []
  node.forEach((child) => {
    content.push(
      child.isText
        ? { type: 'text', text: child.text ?? '' }
        : { type: 'chord', inner: String(child.attrs.inner) },
    )
  })
  return runs(content)
}

export function sameStructure(a: Canonical, b: Canonical): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}
