<script setup lang="ts">
import { computed } from 'vue'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { t, type CopyKey } from '@/copy'
import type { AutosaveState } from '@/editor/autosave'

/**
 * The chart's save status (B3 PLAN.md §9.2, EDT-07): nothing until this session has saved, then
 * Saved (or Saved on this device while offline), Unsaved changes, Saving…, and each failure with
 * its next step. Every claim here follows a write that committed.
 */
const props = defineProps<{ state: AutosaveState; online: boolean }>()
const emit = defineEmits<{ retry: []; exportCopy: [] }>()

const line = computed<CopyKey | null>(() => {
  switch (props.state.kind) {
    case 'idle':
      return null
    // Paused for another window's change: the text here is unsaved until the musician chooses.
    case 'changed':
      return 'save.unsavedShort'
    case 'saved':
      return props.online ? 'save.saved' : 'save.savedOnDevice'
    case 'unsaved':
      return 'save.unsavedShort'
    case 'saving':
      return 'save.saving'
    case 'switched':
      return 'editor.switched'
    case 'failed':
      return props.state.reason === 'storage-full'
        ? 'form.storageFull'
        : props.state.reason === 'invalid'
          ? 'editor.tooLong'
          : 'save.failed'
  }
})

const failed = computed(() => props.state.kind === 'failed' || props.state.kind === 'switched')
const retryable = computed(() => props.state.kind === 'failed' && props.state.reason !== 'invalid')
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-2 text-sm"
    data-testid="save-status"
    :data-state="state.kind"
  >
    <template v-if="line !== null">
      <Button
        v-if="retryable && state.kind === 'failed' && state.reason === 'failed'"
        variant="ghost"
        class="h-auto min-h-11 whitespace-normal text-left text-destructive"
        @click="emit('retry')"
      >
        {{ t(line) }}
      </Button>
      <span
        v-else
        :class="failed ? 'text-destructive' : 'text-muted-foreground'"
        class="inline-flex items-center gap-1"
      >
        <Spinner v-if="state.kind === 'saving'" />
        {{ t(line) }}
      </span>
      <Button
        v-if="state.kind === 'failed' && state.reason === 'storage-full'"
        variant="outline"
        class="min-h-11"
        @click="emit('retry')"
      >
        {{ t('action.tryAgain') }}
      </Button>
      <Button
        v-if="state.kind === 'failed'"
        variant="outline"
        class="min-h-11"
        @click="emit('exportCopy')"
      >
        {{ t('action.exportCopy') }}
      </Button>
    </template>
  </div>
</template>
