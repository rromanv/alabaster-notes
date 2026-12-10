import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { sectionTone, type SectionTone } from '@/library/section-map'

interface TopBlock {
  readonly node: PMNode
  readonly pos: number
  readonly size: number
}

function isBlankLyric(node: PMNode): boolean {
  if (node.type.name !== 'lyric') return false
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i)
    if (!child.isText || (child.text ?? '').trim() !== '') return false
  }
  return true
}

function isCommentSection(node: PMNode): boolean {
  return (
    node.type.name === 'kept' &&
    node.attrs.role === 'note' &&
    typeof node.attrs.label === 'string' &&
    node.attrs.label.length > 0
  )
}

function isExplicitCardStop(node: PMNode): boolean {
  if (node.type.name !== 'kept') return false
  const role = String(node.attrs.role)
  return role === 'sectionStart' || role === 'sectionEnd' || role === 'literal'
}

function isCommentCardStop(node: PMNode): boolean {
  if (node.type.name !== 'kept') return false
  const role = String(node.attrs.role)
  return (
    role === 'sectionStart' ||
    role === 'sectionEnd' ||
    role === 'literal' ||
    role === 'details' ||
    isCommentSection(node)
  )
}

function trimTrailingBlanks(blocks: readonly TopBlock[], start: number, end: number): number {
  let last = end
  while (last > start) {
    const entry = blocks[last]
    if (entry === undefined || !isBlankLyric(entry.node)) break
    last -= 1
  }
  return last
}

function buildSectionCardDecorations(doc: PMNode): DecorationSet {
  const blocks: TopBlock[] = []
  doc.forEach((node, offset) => {
    blocks.push({ node, pos: offset, size: node.nodeSize })
  })

  const decorations: Decoration[] = []
  const pushCard = (start: number, end: number, tone: SectionTone): void => {
    for (let idx = start; idx <= end; idx += 1) {
      const entry = blocks[idx]
      if (entry === undefined) continue
      const classes = ['ce-card', `ce-card-${tone}`]
      if (idx === start) classes.push('ce-card-start')
      if (idx === end) classes.push('ce-card-end')
      if (idx > start && idx < end) classes.push('ce-card-mid')
      decorations.push(
        Decoration.node(entry.pos, entry.pos + entry.size, { class: classes.join(' ') }),
      )
    }
  }

  let i = 0
  while (i < blocks.length) {
    const entry = blocks[i]
    if (entry === undefined) break
    const { node } = entry

    if (node.type.name === 'kept' && node.attrs.role === 'sectionStart') {
      const tone = sectionTone({
        kind: (node.attrs.kind as string | null) ?? null,
        label: (node.attrs.label as string | null) ?? null,
      })
      let end = i
      let closed = false
      for (let j = i + 1; j < blocks.length; j += 1) {
        const next = blocks[j]
        if (next === undefined) break
        if (next.node.type.name === 'kept' && next.node.attrs.role === 'sectionEnd') {
          end = j
          closed = true
          break
        }
        if (isExplicitCardStop(next.node)) break
        end = j
      }
      const cardEnd = closed ? end : trimTrailingBlanks(blocks, i, end)
      pushCard(i, cardEnd, tone)
      i = cardEnd + 1
      continue
    }

    if (isCommentSection(node)) {
      const tone = sectionTone({
        kind: (node.attrs.kind as string | null) ?? null,
        label: (node.attrs.label as string | null) ?? null,
      })
      let end = i
      for (let j = i + 1; j < blocks.length; j += 1) {
        const next = blocks[j]
        if (next === undefined || isCommentCardStop(next.node)) break
        end = j
      }
      const cardEnd = trimTrailingBlanks(blocks, i, end)
      pushCard(i, cardEnd, tone)
      i = cardEnd + 1
      continue
    }

    i += 1
  }

  return DecorationSet.create(doc, decorations)
}

const SECTION_CARDS_KEY = new PluginKey<DecorationSet>('sectionCards')

export const SectionCards = Extension.create({
  name: 'sectionCards',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: SECTION_CARDS_KEY,
        state: {
          init(_config, state) {
            return buildSectionCardDecorations(state.doc)
          },
          apply(tr, prev) {
            return tr.docChanged ? buildSectionCardDecorations(tr.doc) : prev
          },
        },
        props: {
          decorations(state) {
            return SECTION_CARDS_KEY.getState(state) ?? DecorationSet.empty
          },
        },
      }),
    ]
  },
})
