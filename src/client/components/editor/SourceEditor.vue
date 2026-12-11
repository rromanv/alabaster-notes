<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

import { t } from '@/copy'
import type { EditorSession } from '@/editor/session'
import type { CompletionLists } from '@/editor/source/complete'
import type { SourceContext } from '@/editor/source/context'
import { createSourceEditor, type SourceEditor } from '@/editor/source/create'

/**
 * The Source editor (B3 PLAN.md §4), a view of the session's text. CodeMirror is mounted in an
 * open shadow root: there its styles go into a constructed stylesheet, which the app's
 * `style-src 'self'` allows, where in the document it would write a `<style>` element (§4.1).
 */
/** `inert`: read-only while a confirmed account switch runs (§18 AM2), from the moment it mounts. */
const props = defineProps<{
  session: EditorSession
  completions: () => CompletionLists
  inert?: boolean
  scrollMarginTop?: () => number
}>()
const emit = defineEmits<{ context: [context: SourceContext]; save: []; refused: [] }>()

const host = useTemplateRef<HTMLElement>('host')
let editor: SourceEditor | null = null
let detach: (() => void) | null = null

function eolOf(text: string): string {
  return /\r\n|\r|\n/.exec(text)?.[0] ?? '\n'
}

onMounted(() => {
  const element = host.value
  if (element === null) return
  const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
  const parent = document.createElement('div')
  root.append(parent)
  editor = createSourceEditor({
    parent,
    root,
    text: props.session.text,
    eol: eolOf(props.session.text),
    label: t('editor.sourceLabel'),
    scrollMarginTop: props.scrollMarginTop,
    handlers: {
      onChange: (text, kind) => {
        props.session.edit(text, kind)
      },
      onContext: (context) => {
        emit('context', context)
      },
      onUndo: () => props.session.undo(),
      onRedo: () => props.session.redo(),
      onSave: () => {
        emit('save')
      },
      onRefuse: () => {
        emit('refused')
      },
      completions: () => props.completions(),
    },
  })
  if (props.inert) editor.setReadOnly(true)
  detach = props.session.attach({
    replace(text, cursor) {
      editor?.replace(text, cursor)
    },
  })
})

watch(
  () => props.inert,
  (inert) => {
    editor?.setReadOnly(inert)
  },
)

onBeforeUnmount(() => {
  detach?.()
  editor?.destroy()
  editor = null
})

defineExpose({
  edit: (from: number, to: number, insert: string, cursorAt: number) => {
    if (!props.inert) editor?.edit(from, to, insert, cursorAt)
  },
  insertSnippet: (before: string, after?: string, opts?: { readonly block?: boolean }) => {
    if (!props.inert) editor?.insertSnippet(before, after, opts)
  },
  focusOffset: (offset: number) => editor?.focusOffset(offset),
  focus: () => {
    if (editor === null) return
    if (!editor.view.hasFocus) editor.view.focus()
    editor.view.dispatch({ scrollIntoView: true })
  },
})
</script>

<template>
  <div ref="host" class="ce-source" data-testid="source-editor" />
</template>
