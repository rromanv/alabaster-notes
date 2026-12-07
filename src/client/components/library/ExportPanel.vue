<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy/en'
import type { PreparedFile } from '@/export/download'

/**
 * Prepare, then Save or Share (B2 PLAN.md §8.3). Sharing is a separate tap once the file is ready,
 * which iOS requires. The status never says the file was saved: only that it was handed over.
 * While a file is prepared, Prepare stays focusable (aria-disabled, not disabled, so focus never
 * drops to the page); once ready, focus moves to Save only if it was still on Prepare (MR F11).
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
const prepareButton = useTemplateRef<{ $el: HTMLElement }>('prepareButton')
const saveButton = useTemplateRef<{ $el: HTMLElement }>('saveButton')
/** Loaded while preparing, so Save and Share run straight from the tap (iOS needs that). */
let download: typeof import('@/export/download') | null = null

async function onPrepare(): Promise<void> {
  if (state.value.kind === 'preparing') return
  state.value = { kind: 'preparing' }
  try {
    const file = await props.prepare()
    if (file === null) {
      state.value = { kind: 'nothing' }
      return
    }
    download = await import('@/export/download')
    const hadFocus = document.activeElement === prepareButton.value?.$el
    state.value = { kind: 'ready', file, share: download.canShareFile(file) }
    if (hadFocus) {
      await nextTick()
      saveButton.value?.$el.focus()
    }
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

const status = computed(() => {
  const current = state.value
  switch (current.kind) {
    case 'preparing':
      return t('export.preparing')
    case 'ready':
      return format('export.ready', { name: current.file.name })
    case 'handed':
      return format('export.handed', { name: current.file.name })
    case 'nothing':
      return t('export.nothing')
    case 'idle':
    case 'failed':
      return null
  }
})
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
        v-if="state.kind !== 'ready' && state.kind !== 'handed'"
        ref="prepareButton"
        variant="outline"
        :aria-disabled="state.kind === 'preparing' ? 'true' : undefined"
        :aria-busy="state.kind === 'preparing' ? 'true' : undefined"
        @click="onPrepare"
      >
        <Spinner v-if="state.kind === 'preparing'" />
        {{ props.label }}
      </Button>
      <template v-else>
        <Button ref="saveButton" @click="onSave">{{ t('export.save') }}</Button>
        <Button v-if="state.share" variant="outline" @click="onShare">{{
          t('export.share')
        }}</Button>
      </template>
    </div>
    <LiveRegion :text="status" />
    <LiveRegion role="alert" :text="state.kind === 'failed' ? t('export.failed') : null" />
    <p v-if="props.note" class="text-sm text-muted-foreground">{{ props.note }}</p>
  </div>
</template>
