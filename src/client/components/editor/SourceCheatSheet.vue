<script setup lang="ts">
import { t, type CopyKey } from '@/copy'

import type { SourceSnippet } from './SourceToolbar.vue'

interface CheatSheetItem {
  readonly id: string
  readonly example: string
  readonly descKey: CopyKey
  readonly snippet: SourceSnippet
}

interface CheatSheetGroup {
  readonly id: string
  readonly titleKey: CopyKey
  readonly items: readonly CheatSheetItem[]
}

const props = defineProps<{
  readonly disabled?: boolean
  readonly maxHeight?: number | null
}>()

const emit = defineEmits<{
  insert: [snippet: SourceSnippet]
}>()

const GROUPS: readonly CheatSheetGroup[] = [
  {
    id: 'chords',
    titleKey: 'editor.cheatSheet.group.chords',
    items: [
      {
        id: 'chord',
        example: '[G]Lyrics',
        descKey: 'editor.cheatSheet.item.chord',
        snippet: { before: '[', after: ']' },
      },
      {
        id: 'slash',
        example: '[D/F#]',
        descKey: 'editor.cheatSheet.item.slash',
        snippet: { before: '[D/F#]' },
      },
      {
        id: 'inlineCue',
        example: '[*softly]',
        descKey: 'editor.cheatSheet.item.inlineCue',
        snippet: { before: '[*', after: ']' },
      },
    ],
  },
  {
    id: 'details',
    titleKey: 'editor.cheatSheet.group.details',
    items: [
      {
        id: 'title',
        example: '{title: ...}',
        descKey: 'editor.cheatSheet.item.title',
        snippet: { before: '{title: ', after: '}', block: true },
      },
      {
        id: 'artist',
        example: '{artist: ...}',
        descKey: 'editor.cheatSheet.item.artist',
        snippet: { before: '{artist: ', after: '}', block: true },
      },
      {
        id: 'key',
        example: '{key: G}',
        descKey: 'editor.cheatSheet.item.key',
        snippet: { before: '{key: ', after: '}', block: true },
      },
      {
        id: 'tempo',
        example: '{tempo: 76}',
        descKey: 'editor.cheatSheet.item.tempo',
        snippet: { before: '{tempo: ', after: '}', block: true },
      },
      {
        id: 'duration',
        example: '{duration: 4:15}',
        descKey: 'editor.cheatSheet.item.duration',
        snippet: { before: '{duration: ', after: '}', block: true },
      },
    ],
  },
  {
    id: 'sections',
    titleKey: 'editor.cheatSheet.group.sections',
    items: [
      {
        id: 'verse',
        example: '{start_of_verse} ... {end_of_verse}',
        descKey: 'editor.cheatSheet.item.verse',
        snippet: { before: '{start_of_verse}\n', after: '\n{end_of_verse}', block: true },
      },
      {
        id: 'chorus',
        example: '{start_of_chorus} ... {end_of_chorus}',
        descKey: 'editor.cheatSheet.item.chorus',
        snippet: { before: '{start_of_chorus}\n', after: '\n{end_of_chorus}', block: true },
      },
      {
        id: 'chorusRecall',
        example: '{chorus}',
        descKey: 'editor.cheatSheet.item.chorusRecall',
        snippet: { before: '{chorus}', block: true },
      },
    ],
  },
  {
    id: 'notes',
    titleKey: 'editor.cheatSheet.group.notes',
    items: [
      {
        id: 'comment',
        example: '{comment: Quietly}',
        descKey: 'editor.cheatSheet.item.comment',
        snippet: { before: '{comment: ', after: '}', block: true },
      },
      {
        id: 'harmony',
        example: '{soh}Harmony{eoh}',
        descKey: 'editor.cheatSheet.item.harmony',
        snippet: { before: '{soh}', after: '{eoh}' },
      },
      {
        id: 'define',
        example: '{define: D/F# base-fret 1 frets 2 0 0 2 3 2}',
        descKey: 'editor.cheatSheet.item.define',
        snippet: { before: '{define: ', after: ' base-fret 1 frets x x x x x x}', block: true },
      },
    ],
  },
]
</script>

<template>
  <section
    id="source-cheat-sheet"
    aria-labelledby="source-cheat-sheet-heading"
    :style="
      props.maxHeight !== undefined && props.maxHeight !== null
        ? { maxHeight: `${props.maxHeight}px` }
        : undefined
    "
    class="flex max-h-80 flex-col gap-3 overflow-y-auto overscroll-contain rounded-xl border bg-card p-4"
    data-testid="source-cheat-sheet"
  >
    <div class="flex flex-col gap-0.5">
      <h2 id="source-cheat-sheet-heading" class="text-sm font-semibold">
        {{ t('editor.cheatSheet.title') }}
      </h2>
      <p class="text-xs text-muted-foreground">{{ t('editor.cheatSheet.subtitle') }}</p>
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <div v-for="group in GROUPS" :key="group.id" class="flex flex-col gap-1.5">
        <h3 class="text-xs font-semibold text-muted-foreground">{{ t(group.titleKey) }}</h3>
        <ul class="flex flex-col gap-1">
          <li v-for="item in group.items" :key="item.id">
            <button
              type="button"
              :disabled="disabled"
              :data-testid="`cheat-sheet-insert-${item.id}`"
              class="flex min-h-11 w-full flex-col items-start justify-center gap-0.5 rounded-lg border border-transparent px-2.5 py-1.5 text-left transition-colors hover:border-border hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              @pointerdown.prevent
              @mousedown.prevent
              @click="emit('insert', item.snippet)"
            >
              <code class="font-mono text-xs font-semibold text-primary break-all">
                {{ item.example }}
              </code>
              <span class="text-xs text-muted-foreground">{{ t(item.descKey) }}</span>
            </button>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
