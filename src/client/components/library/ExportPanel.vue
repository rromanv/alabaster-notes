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

async function onPrepare(): Promise<void> {
  state.value = { kind: 'preparing' }
  try {
    const file = await props.prepare()
    if (file === null) {
      state.value = { kind: 'nothing' }
      return
    }
    const { canShareFile } = await import('@/export/download')
    state.value = { kind: 'ready', file, share: canShareFile(file) }
  } catch {
    state.value = { kind: 'failed' }
  }
}

async function onSave(): Promise<void> {
  if (state.value.kind !== 'ready' && state.value.kind !== 'handed') return
  const { saveFile } = await import('@/export/download')
  saveFile(state.value.file)
  state.value = { kind: 'handed', file: state.value.file, share: state.value.share }
}

async function onShare(): Promise<void> {
  if (state.value.kind !== 'ready' && state.value.kind !== 'handed') return
  const current = state.value
  const { shareFile } = await import('@/export/download')
  if (await shareFile(current.file))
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
