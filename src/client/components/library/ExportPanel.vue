<script setup lang="ts">
import { ref } from 'vue'

import { Button } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import type { PreparedFile } from '@/export/download'

/**
 * Prepare, then Save or Share (B2 PLAN.md §8.3). Sharing is a separate tap once the file is ready,
 * which iOS requires. The status never says the file was saved: only that it was handed over.
 */
const props = defineProps<{
  label: string
  prepare: () => Promise<PreparedFile | null>
  note?: string
}>()

type State =
  | { kind: 'idle' }
  | { kind: 'preparing' }
  | { kind: 'ready'; file: PreparedFile; share: boolean }
  | { kind: 'handed'; file: PreparedFile; share: boolean }
  | { kind: 'failed' }
  | { kind: 'nothing' }

const state = ref<State>({ kind: 'idle' })
/** Loaded while preparing, so Save and Share run straight from the tap (iOS needs that). */
let download: typeof import('@/export/download') | null = null

async function onPrepare(): Promise<void> {
  state.value = { kind: 'preparing' }
  try {
    const file = await props.prepare()
    if (file === null) {
      state.value = { kind: 'nothing' }
      return
    }
    download = await import('@/export/download')
    state.value = { kind: 'ready', file, share: download.canShareFile(file) }
  } catch {
    state.value = { kind: 'failed' }
  }
}

function onSave(): void {
  const current = state.value
  if ((current.kind !== 'ready' && current.kind !== 'handed') || download === null) return
  download.saveFile(current.file)
  state.value = { kind: 'handed', file: current.file, share: current.share }
}

async function onShare(): Promise<void> {
  const current = state.value
  if ((current.kind !== 'ready' && current.kind !== 'handed') || download === null) return
  if (await download.shareFile(current.file))
    state.value = { kind: 'handed', file: current.file, share: current.share }
}
</script>

<template>
  <div
    class="flex flex-col gap-2"
    data-testid="export-panel"
    :data-label="props.label"
    :data-state="state.kind"
  >
    <div class="flex flex-wrap gap-2">
      <Button
        v-if="state.kind === 'idle' || state.kind === 'failed' || state.kind === 'nothing'"
        variant="outline"
        @click="onPrepare"
      >
        {{ props.label }}
      </Button>
      <template v-else-if="state.kind === 'ready' || state.kind === 'handed'">
        <Button @click="onSave">{{ t('export.save') }}</Button>
        <Button v-if="state.share" variant="outline" @click="onShare">{{
          t('export.share')
        }}</Button>
      </template>
    </div>
    <p v-if="state.kind === 'preparing'" role="status">{{ t('export.preparing') }}</p>
    <p v-else-if="state.kind === 'ready'" role="status">
      {{ format('export.ready', { name: state.file.name }) }}
    </p>
    <p v-else-if="state.kind === 'handed'" role="status">
      {{ format('export.handed', { name: state.file.name }) }}
    </p>
    <p v-else-if="state.kind === 'failed'" role="alert">{{ t('export.failed') }}</p>
    <p v-else-if="state.kind === 'nothing'" role="status">{{ t('export.nothing') }}</p>
    <p v-if="props.note" class="text-sm text-muted-foreground">{{ props.note }}</p>
  </div>
</template>
