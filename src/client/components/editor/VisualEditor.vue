<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

import { t } from '@/copy/en'
import type { EditorSession } from '@/editor/session'
import {
  insertChord,
  removeChord,
  replaceChord,
  replaceWith,
  type VisualContext,
} from '@/editor/visual/commands'
import { createVisualEditor, type VisualRefusal } from '@/editor/visual/create'
import { project } from '@/editor/visual/project'

/**
 * The visual editor (B3 PLAN.md §3), a view of the session's text. It reports what the musician
 * typed to the session; the session's own changes come back through `replace`. A text with no
 * projection (it can be edited only in Source) is reported, and the screen switches modes.
 */
/** `inert`: read-only while a confirmed account switch runs (§18 AM2), from the moment it mounts. */
const props = defineProps<{ session: EditorSession; inert?: boolean }>()
const emit = defineEmits<{
  context: [context: VisualContext]
  refused: [reason: VisualRefusal, role: string | null]
  unprojectable: []
  save: []
  chordEntry: []
}>()

const host = useTemplateRef<HTMLElement>('host')
let editor: Editor | null = null
let detach: (() => void) | null = null

onMounted(() => {
  const element = host.value
  const projection = project(props.session.text)
  if (element === null || projection === null) {
    emit('unprojectable')
    return
  }
  editor = createVisualEditor({
    element,
    projection,
    label: t('editor.visualLabel'),
    handlers: {
      onChange: (text, kind) => {
        props.session.edit(text, kind)
      },
      onContext: (context) => {
        emit('context', context)
      },
      onRefuse: (reason, role) => {
        emit('refused', reason, role)
      },
      onUndo: () => props.session.undo(),
      onRedo: () => props.session.redo(),
      onSave: () => {
        emit('save')
      },
      onChordEntry: () => {
        emit('chordEntry')
      },
    },
  })
  if (props.inert) editor.setEditable(false)
  detach = props.session.attach({
    replace(text, cursor) {
      const next = project(text)
      if (editor === null) return
      if (next === null) {
        emit('unprojectable')
        return
      }
      replaceWith(editor, next, { cursor, fromSession: true })
    },
  })
})

watch(
  () => props.inert,
  (inert) => {
    editor?.setEditable(!inert)
  },
)

let cancelPin: (() => void) | null = null

onBeforeUnmount(() => {
  cancelPin?.()
  cancelPin = null
  detach?.()
  editor?.destroy()
  editor = null
})

function focusEditor(pinAcrossLayout = false): void {
  if (editor === null || editor.isDestroyed) return
  cancelPin?.()
  cancelPin = null
  const { view } = editor
  // Focus ProseMirror directly instead of Tiptap's `commands.focus()` and keep the saved selection
  // across focus/layout: on iOS Safari, Tiptap's `view.dom.focus()` and layout shifts from closing
  // the mobile Chords panel can emit a `selectionchange` at the top of the song.
  const savedDoc = view.state.doc
  const savedSel = view.state.selection
  const apply = (): void => {
    if (editor === null || editor.isDestroyed || view.state.doc !== savedDoc) return
    view.focus()
    const tr = view.state.selection.eq(savedSel)
      ? view.state.tr.scrollIntoView()
      : view.state.tr.setSelection(savedSel).scrollIntoView()
    view.dispatch(tr)
    const dom = view.domAtPos(savedSel.head).node
    const line = (dom instanceof Element ? dom : dom.parentElement)?.closest('.ce-lyric')
    if (line && typeof line.scrollIntoView === 'function') {
      line.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }
  apply()
  if (!pinAcrossLayout) return
  let active = true
  let frame: number | null = null
  const stop = (): void => {
    active = false
    if (frame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frame)
      frame = null
    }
    view.dom.removeEventListener('pointerdown', stop)
    view.dom.removeEventListener('keydown', stop)
    view.dom.removeEventListener('beforeinput', stop)
  }
  view.dom.addEventListener('pointerdown', stop, { once: true })
  view.dom.addEventListener('keydown', stop, { once: true })
  view.dom.addEventListener('beforeinput', stop, { once: true })
  cancelPin = stop
  void nextTick(() => {
    if (!active) return
    apply()
    if (typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(() => {
        frame = null
        if (!active) return
        apply()
        stop()
      })
    } else {
      stop()
    }
  })
}

defineExpose({
  insertChord: (inner: string) =>
    editor === null || props.inert ? false : insertChord(editor, inner),
  replaceChord: (pos: number, inner: string, expected?: string, caretAfter = false) =>
    editor === null || props.inert ? false : replaceChord(editor, pos, inner, expected, caretAfter),
  removeChord: (pos: number, expected?: string) =>
    editor === null || props.inert ? false : removeChord(editor, pos, expected),
  focus: focusEditor,
})
</script>

<template>
  <div ref="host" class="ce-host" data-testid="visual-editor" />
</template>
