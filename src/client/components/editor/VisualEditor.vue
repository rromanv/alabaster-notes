<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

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

onBeforeUnmount(() => {
  detach?.()
  editor?.destroy()
  editor = null
})

defineExpose({
  insertChord: (inner: string) =>
    editor === null || props.inert ? false : insertChord(editor, inner),
  replaceChord: (pos: number, inner: string, expected?: string, caretAfter = false) =>
    editor === null || props.inert ? false : replaceChord(editor, pos, inner, expected, caretAfter),
  removeChord: (pos: number, expected?: string) =>
    editor === null || props.inert ? false : removeChord(editor, pos, expected),
  focus: () => {
    editor?.commands.focus()
    editor?.commands.scrollIntoView()
  },
})
</script>

<template>
  <div ref="host" class="ce-host" data-testid="visual-editor" />
</template>
