<script setup lang="ts">
import { X } from '@lucide/vue'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy'
import type { PreparedFile } from '@/export/download'

/**
 * Prepare, then Save or Share (B2 PLAN.md §8.3, C2 AM6). Sharing is a separate tap once the file
 * is ready, which iOS requires. The status never says the file was saved: only that it was handed
 * over. When `ownerKey` is supplied, changing accounts resets any prepared file immediately and
 * blocks handing over a file prepared for another owner.
 */
const props = defineProps<{
  label: string
  prepare: () => Promise<PreparedFile | null>
  note?: string
  /** Hide controls while idle (triggered from a menu); live regions remain mounted. */
  triggered?: boolean
  /** Account/library key; changing it resets prepared output so files never cross accounts. */
  ownerKey?: string | null
  /** Optional custom failure copy (string or error-to-message mapper). */
  errorCopy?: string | ((error: unknown) => string)
  /** Disable preparation, saving, and sharing while the parent surface is gated (e.g. BFCache resume). */
  disabled?: boolean
}>()
const emit = defineEmits<{
  dismiss: []
  handed: [file: PreparedFile]
  failed: [error: unknown]
}>()

type State =
  | { kind: 'idle' }
  | { kind: 'preparing' }
  | { kind: 'ready'; file: PreparedFile; share: boolean; owner: string | null | undefined }
  | { kind: 'handed'; file: PreparedFile; share: boolean; owner: string | null | undefined }
  | { kind: 'failed'; message: string }
  | { kind: 'nothing' }

const state = ref<State>({ kind: 'idle' })
const prepareButton = useTemplateRef<{ $el: HTMLElement }>('prepareButton')
const saveButton = useTemplateRef<{ $el: HTMLElement }>('saveButton')
/** Loaded while preparing, so Save and Share run straight from the tap (iOS needs that). */
let download: typeof import('@/export/download') | null = null
let run = 0

function resolveErrorCopy(error: unknown): string {
  if (typeof props.errorCopy === 'function') return props.errorCopy(error)
  return props.errorCopy ?? t('export.failed')
}

async function onPrepare(focusReady = false, runPrepare = props.prepare): Promise<void> {
  if (props.disabled) return
  if (!focusReady && state.value.kind === 'preparing') return
  const mine = (run += 1)
  const originOwner = props.ownerKey
  state.value = { kind: 'preparing' }
  if (focusReady) {
    await nextTick()
    if (mine !== run) return
    prepareButton.value?.$el.focus()
  }
  try {
    const file = await runPrepare()
    if (mine !== run || props.ownerKey !== originOwner) return
    if (file === null) {
      state.value = { kind: 'nothing' }
      return
    }
    download = await import('@/export/download')
    if (mine !== run || props.ownerKey !== originOwner) return
    const hadFocus = focusReady || document.activeElement === prepareButton.value?.$el
    state.value = { kind: 'ready', file, share: download.canShareFile(file), owner: originOwner }
    if (hadFocus) {
      await nextTick()
      if (mine === run) saveButton.value?.$el.focus()
    }
  } catch (error: unknown) {
    if (mine === run) {
      state.value = { kind: 'failed', message: resolveErrorCopy(error) }
      emit('failed', error)
    }
  }
}

function reset(): void {
  run += 1
  state.value = { kind: 'idle' }
}

watch(
  () => props.ownerKey,
  () => {
    if (state.value.kind !== 'idle') reset()
  },
)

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
  if (props.disabled) return
  const current = state.value
  if (
    (current.kind !== 'ready' && current.kind !== 'handed') ||
    download === null ||
    props.ownerKey !== current.owner
  ) {
    return
  }
  download.saveFile(current.file)
  state.value = { kind: 'handed', file: current.file, share: current.share, owner: current.owner }
  emit('handed', current.file)
}

async function onShare(): Promise<void> {
  if (props.disabled) return
  const current = state.value
  if (
    (current.kind !== 'ready' && current.kind !== 'handed') ||
    download === null ||
    props.ownerKey !== current.owner
  ) {
    return
  }
  const mine = run
  const shared = await download.shareFile(current.file)
  if (!shared || mine !== run || props.ownerKey !== current.owner) return
  state.value = { kind: 'handed', file: current.file, share: current.share, owner: current.owner }
  emit('handed', current.file)
}

const status = computed(() => {
  const current = state.value
  switch (current.kind) {
    case 'preparing':
      return t('export.preparing')
    case 'ready':
      return format(current.file.partialBackup ? 'backup.partialReady' : 'export.ready', {
        name: current.file.name,
      })
    case 'handed':
      return format(current.file.partialBackup ? 'backup.partialHanded' : 'export.handed', {
        name: current.file.name,
      })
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
        class="max-w-full whitespace-normal"
        :disabled="props.disabled"
        :aria-disabled="props.disabled || state.kind === 'preparing' ? 'true' : undefined"
        :aria-busy="state.kind === 'preparing' ? 'true' : undefined"
        @click="() => onPrepare()"
      >
        <Spinner v-if="state.kind === 'preparing'" />
        {{ props.label }}
      </Button>
      <template v-else>
        <Button ref="saveButton" :disabled="props.disabled" @click="onSave">{{
          t('export.save')
        }}</Button>
        <Button v-if="state.share" variant="outline" :disabled="props.disabled" @click="onShare">{{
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
    <LiveRegion :text="status" class="wrap-anywhere" />
    <LiveRegion role="alert" :text="state.kind === 'failed' ? state.message : null" />
    <p v-if="props.note" class="text-sm text-muted-foreground">{{ props.note }}</p>
  </div>
</template>
