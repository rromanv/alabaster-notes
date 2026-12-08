<script setup lang="ts">
import { X } from '@lucide/vue'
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
 * In `triggered` mode (started from a menu), the status live regions stay mounted empty from the
 * start (MR F12) while the controls show only once an export is active.
 */
const props = defineProps<{
  label: string
  prepare: () => Promise<PreparedFile | null>
  note?: string
  /** Hide controls while idle (triggered from a menu); live regions remain mounted. */
  triggered?: boolean
}>()
const emit = defineEmits<{ dismiss: [] }>()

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
let run = 0

async function onPrepare(focusReady = false, runPrepare = props.prepare): Promise<void> {
  if (!focusReady && state.value.kind === 'preparing') return
  const mine = (run += 1)
  state.value = { kind: 'preparing' }
  if (focusReady) {
    await nextTick()
    if (mine !== run) return
    prepareButton.value?.$el.focus()
  }
  try {
    const file = await runPrepare()
    if (mine !== run) return
    if (file === null) {
      state.value = { kind: 'nothing' }
      return
    }
    download = await import('@/export/download')
    if (mine !== run) return
    const hadFocus = focusReady || document.activeElement === prepareButton.value?.$el
    state.value = { kind: 'ready', file, share: download.canShareFile(file) }
    if (hadFocus) {
      await nextTick()
      if (mine === run) saveButton.value?.$el.focus()
    }
  } catch {
    if (mine === run) state.value = { kind: 'failed' }
  }
}

function reset(): void {
  run += 1
  state.value = { kind: 'idle' }
}

function onDismiss(): void {
  reset()
  emit('dismiss')
}

defineExpose({
  start: (runPrepare?: () => Promise<PreparedFile | null>) => {
    void onPrepare(true, runPrepare ?? props.prepare)
  },
  reset,
})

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
    :class="
      props.triggered && state.kind === 'idle'
        ? 'sr-only'
        : props.triggered
          ? 'flex flex-col gap-2 rounded-lg border bg-card p-3'
          : 'flex flex-col gap-2'
    "
    data-testid="export-panel"
    :data-label="props.label"
    :data-state="state.kind"
  >
    <div v-if="!props.triggered || state.kind !== 'idle'" class="flex flex-wrap items-center gap-2">
      <Button
        v-if="state.kind !== 'ready' && state.kind !== 'handed'"
        ref="prepareButton"
        variant="outline"
        :aria-disabled="state.kind === 'preparing' ? 'true' : undefined"
        :aria-busy="state.kind === 'preparing' ? 'true' : undefined"
        @click="() => onPrepare()"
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
      <Button
        v-if="props.triggered"
        variant="ghost"
        size="icon"
        class="ml-auto"
        :aria-label="t('action.done')"
        @click="onDismiss"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
    <LiveRegion :text="status" />
    <LiveRegion role="alert" :text="state.kind === 'failed' ? t('export.failed') : null" />
    <p v-if="props.note" class="text-sm text-muted-foreground">{{ props.note }}</p>
  </div>
</template>
