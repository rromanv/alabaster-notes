import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'

import { APP } from './meta'

/**
 * Line endings after an edit (B3 PLAN.md §3.3). Enter gives both halves the line's terminator and
 * a join keeps the first line's; then the last block gets none, and any other block without one
 * gets the chart's. So the document always equals its own re-projection.
 */
export const NormalizeEndings = Extension.create({
  name: 'normalizeEndings',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('normalizeEndings'),
        appendTransaction(transactions, _before, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const doc = state.doc
          let tr: Transaction | null = null
          let offset = 0
          for (let index = 0; index < doc.childCount; index += 1) {
            const node = doc.child(index)
            const own = String(node.attrs.eol ?? '')
            const wanted =
              index === doc.childCount - 1 ? '' : own === '' ? String(doc.attrs.eol) : own
            if (own !== wanted) {
              tr ??= state.tr
              tr.setNodeAttribute(offset, 'eol', wanted)
            }
            offset += node.nodeSize
          }
          return tr?.setMeta(APP, true) ?? null
        },
      }),
    ]
  },
})
