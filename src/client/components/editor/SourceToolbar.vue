<script setup lang="ts">
import { BookOpen } from '@lucide/vue'

import { t, type CopyKey } from '@/copy'
import { cn } from '@/lib/utils'

export interface SourceSnippet {
  readonly before: string
  readonly after?: string
  readonly block?: boolean
}

interface ToolbarItem {
  readonly id: string
  readonly chip?: string
  readonly labelKey?: CopyKey
  readonly ariaKey: CopyKey
  readonly mono: boolean
  readonly snippet: SourceSnippet
}

defineProps<{
  disabled?: boolean
  guideOpen: boolean
}>()

const emit = defineEmits<{
  insert: [snippet: SourceSnippet]
  'toggle-guide': []
}>()

const ITEMS: readonly ToolbarItem[] = [
  {
    id: 'chord',
    chip: '[ ]',
    ariaKey: 'editor.sourceToolbar.chord',
    mono: true,
    snippet: { before: '[', after: ']' },
  },
  {
    id: 'slash',
    chip: '/',
    ariaKey: 'editor.sourceToolbar.slash',
    mono: true,
    snippet: { before: '/' },
  },
  {
    id: 'sharp',
    chip: '#',
    ariaKey: 'editor.sourceToolbar.sharp',
    mono: true,
    snippet: { before: '#' },
  },
  {
    id: 'tag',
    chip: '{ }',
    ariaKey: 'editor.sourceToolbar.tag',
    mono: true,
    snippet: { before: '{', after: '}' },
  },
  {
    id: 'verse',
    labelKey: 'editor.sourceToolbar.verse',
    ariaKey: 'editor.sourceToolbar.verseLabel',
    mono: false,
    snippet: { before: '{start_of_verse}\n', after: '\n{end_of_verse}', block: true },
  },
  {
    id: 'chorus',
    labelKey: 'editor.sourceToolbar.chorus',
    ariaKey: 'editor.sourceToolbar.chorusLabel',
    mono: false,
    snippet: { before: '{start_of_chorus}\n', after: '\n{end_of_chorus}', block: true },
  },
  {
    id: 'bridge',
    labelKey: 'editor.sourceToolbar.bridge',
    ariaKey: 'editor.sourceToolbar.bridgeLabel',
    mono: false,
    snippet: { before: '{start_of_bridge}\n', after: '\n{end_of_bridge}', block: true },
  },
  {
    id: 'comment',
    labelKey: 'editor.sourceToolbar.comment',
    ariaKey: 'editor.sourceToolbar.commentLabel',
    mono: false,
    snippet: { before: '{comment: ', after: '}' },
  },
  {
    id: 'harmony',
    labelKey: 'editor.sourceToolbar.harmony',
    ariaKey: 'editor.sourceToolbar.harmonyLabel',
    mono: false,
    snippet: { before: '{soh}', after: '{eoh}' },
  },
]
</script>

<template>
  <div
    role="toolbar"
    :aria-label="t('editor.sourceToolbar.label')"
    class="flex w-full items-center gap-1.5 overflow-x-auto pt-1 touch-pan-x"
    data-testid="source-toolbar"
  >
    <button
      v-for="item in ITEMS"
      :key="item.id"
      type="button"
      :disabled="disabled"
      :aria-label="t(item.ariaKey)"
      :data-testid="`source-insert-${item.id}`"
      :class="
        cn(
          'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md border border-input bg-card px-2.5 text-xs font-medium text-card-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
          item.mono && 'font-mono text-sm',
        )
      "
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('insert', item.snippet)"
    >
      <span v-if="item.labelKey !== undefined">{{ t(item.labelKey) }}</span>
      <span v-else aria-hidden="true">{{ item.chip }}</span>
    </button>

    <button
      type="button"
      :disabled="disabled"
      :aria-expanded="guideOpen"
      :aria-controls="guideOpen ? 'source-cheat-sheet' : undefined"
      :aria-label="t('editor.sourceToolbar.cheatSheetLabel')"
      data-testid="source-guide-toggle"
      :class="
        cn(
          'inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
          guideOpen
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-input bg-card text-card-foreground hover:bg-accent hover:text-accent-foreground',
        )
      "
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('toggle-guide')"
    >
      <BookOpen class="size-4" aria-hidden="true" />
      <span>{{ t('editor.sourceToolbar.cheatSheet') }}</span>
    </button>
  </div>
</template>
