<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { format, t, type CopyKey } from '@/copy'
import {
  activePedalPreset,
  bindPedalKey,
  DEFAULT_PEDAL_BINDINGS,
  formatPedalKey,
  normalizePedalKey,
  PEDAL_ACTIONS,
  PEDAL_PRESETS,
  pedalKeyCopyKey,
  type PedalAction,
  type PedalBindings,
  type PedalPresetId,
} from '@/performance/pedals'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()

const props = defineProps<{
  bindings: PedalBindings
  active?: boolean
}>()

const emit = defineEmits<{
  'update:bindings': [value: PedalBindings]
  'capturing-change': [capturing: boolean]
}>()

const ACTION_LABELS: Readonly<Record<PedalAction, CopyKey>> = {
  pageDown: 'perform.pedals.action.pageDown',
  pageUp: 'perform.pedals.action.pageUp',
  nextSong: 'perform.pedals.action.nextSong',
  prevSong: 'perform.pedals.action.prevSong',
  toggleAutoScroll: 'perform.pedals.action.toggleAutoScroll',
  nextSection: 'perform.pedals.action.nextSection',
  prevSection: 'perform.pedals.action.prevSection',
}

const PRESET_LIST: readonly { readonly id: PedalPresetId; readonly labelKey: CopyKey }[] = [
  { id: 'standard', labelKey: 'perform.pedals.preset.standard' },
  { id: 'arrowsVertical', labelKey: 'perform.pedals.preset.arrowsVertical' },
  { id: 'twoButtonArrows', labelKey: 'perform.pedals.preset.twoButtonArrows' },
]

const presetSelectId = useId()
const capturingAction = ref<PedalAction | null>(null)
const announcement = ref<string | null>(null)
let swallowKeyupKey: string | null = null

const currentPreset = computed(() => activePedalPreset(props.bindings))
const selectedPreset = computed(() => currentPreset.value ?? 'custom')

function pedalKeyLabel(key: string): string {
  const copyKey = pedalKeyCopyKey(key)
  return copyKey === null ? formatPedalKey(key) : t(copyKey)
}

watch(capturingAction, (next) => {
  emit('capturing-change', next !== null)
})

watch(
  () => props.active,
  (isActive) => {
    if (!isActive) {
      capturingAction.value = null
      swallowKeyupKey = null
    }
  },
)

onBeforeUnmount(() => {
  capturingAction.value = null
  swallowKeyupKey = null
})

function startCapture(action: PedalAction): void {
  if (readiness.resuming) return
  announcement.value = null
  capturingAction.value = action
}

function cancelCapture(): void {
  if (capturingAction.value === null) return
  capturingAction.value = null
  announcement.value = t('perform.pedals.cancelled')
}

function clearAction(action: PedalAction): void {
  if (readiness.resuming) return
  if (capturingAction.value === action) capturingAction.value = null
  const { next } = bindPedalKey(props.bindings, action, null)
  emit('update:bindings', next)
  announcement.value = format('perform.pedals.cleared', { action: t(ACTION_LABELS[action]) })
}

function applyPreset(id: PedalPresetId): void {
  if (readiness.resuming) return
  capturingAction.value = null
  emit('update:bindings', PEDAL_PRESETS[id])
  const labelKey = PRESET_LIST.find((entry) => entry.id === id)?.labelKey
  if (labelKey !== undefined) {
    announcement.value = format('perform.pedals.presetApplied', { preset: t(labelKey) })
  }
}

function onPresetChange(value: string | undefined): void {
  if (value === 'standard' || value === 'arrowsVertical' || value === 'twoButtonArrows') {
    applyPreset(value)
  }
}

function resetDefaults(): void {
  if (readiness.resuming) return
  capturingAction.value = null
  emit('update:bindings', DEFAULT_PEDAL_BINDINGS)
  announcement.value = t('perform.pedals.resetDone')
}

defineExpose({ resetDefaults })

useEventListener(
  window,
  'keydown',
  (event: KeyboardEvent) => {
    const action = capturingAction.value
    if (action === null) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return

    if (event.key === 'Escape') {
      cancelCapture()
      return
    }

    // Swallow matching keyup so WebKit cannot re-activate the focused Change button on Space.
    swallowKeyupKey = event.key
    const normalized = normalizePedalKey(event)
    if (normalized === null) {
      announcement.value = t('perform.pedals.unsupportedKey')
      return
    }

    const { next, clearedAction } = bindPedalKey(props.bindings, action, normalized)
    emit('update:bindings', next)
    capturingAction.value = null
    const keyLabel = pedalKeyLabel(normalized)
    const actionLabel = t(ACTION_LABELS[action])
    announcement.value =
      clearedAction === null
        ? format('perform.pedals.bound', { action: actionLabel, key: keyLabel })
        : format('perform.pedals.boundCleared', {
            action: actionLabel,
            key: keyLabel,
            previous: t(ACTION_LABELS[clearedAction]),
          })
  },
  { capture: true },
)

useEventListener(
  window,
  'keyup',
  (event: KeyboardEvent) => {
    if (swallowKeyupKey !== null && event.key === swallowKeyupKey) {
      event.preventDefault()
      event.stopPropagation()
      swallowKeyupKey = null
    }
  },
  { capture: true },
)
</script>

<template>
  <div class="flex flex-col gap-2.5" :inert="readiness.resuming" data-testid="pedal-bindings-panel">
    <div class="flex items-center justify-between gap-3">
      <label :for="presetSelectId" class="shrink-0 text-sm font-medium">
        {{ t('perform.pedals.presets') }}
      </label>
      <NativeSelect
        :id="presetSelectId"
        :model-value="selectedPreset"
        :disabled="readiness.resuming"
        class="max-w-56"
        data-testid="pedal-preset-select"
        @update:model-value="onPresetChange"
      >
        <option v-for="preset in PRESET_LIST" :key="preset.id" :value="preset.id">
          {{ t(preset.labelKey) }}
        </option>
        <option v-if="currentPreset === null" value="custom" disabled>
          {{ t('perform.pedals.preset.custom') }}
        </option>
      </NativeSelect>
    </div>

    <LiveRegion
      :text="announcement"
      class="text-sm text-muted-foreground"
      data-testid="pedal-status"
    />

    <ul class="divide-y divide-border rounded-lg border bg-card">
      <li
        v-for="action in PEDAL_ACTIONS"
        :key="action"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        :data-testid="`pedal-row-${action}`"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-sm font-medium">{{ t(ACTION_LABELS[action]) }}</span>
          <span
            v-if="capturingAction === action"
            class="text-xs font-medium text-primary"
            data-testid="pedal-listening"
          >
            {{ t('perform.pedals.listening') }}
          </span>
          <div v-else class="flex items-center gap-1.5">
            <Badge
              v-if="props.bindings[action] !== null"
              variant="secondary"
              class="font-mono text-xs"
              :data-testid="`pedal-key-${action}`"
            >
              {{ pedalKeyLabel(props.bindings[action] ?? '') }}
            </Badge>
            <span v-else class="text-xs text-muted-foreground" :data-testid="`pedal-key-${action}`">
              {{ t('perform.pedals.unbound') }}
            </span>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <Button
            v-if="capturingAction === action"
            type="button"
            variant="outline"
            class="min-h-11 px-3"
            data-testid="pedal-cancel-capture"
            @click="cancelCapture"
          >
            {{ t('action.cancel') }}
          </Button>
          <template v-else>
            <Button
              type="button"
              variant="outline"
              class="min-h-11 px-3"
              :disabled="readiness.resuming"
              :aria-label="
                format('perform.pedals.changeAction', { action: t(ACTION_LABELS[action]) })
              "
              :data-testid="`pedal-change-${action}`"
              @click="startCapture(action)"
            >
              {{ t('perform.pedals.change') }}
            </Button>
            <Button
              v-if="props.bindings[action] !== null"
              type="button"
              variant="ghost"
              class="min-h-11 px-3"
              :disabled="readiness.resuming"
              :aria-label="
                format('perform.pedals.clearAction', { action: t(ACTION_LABELS[action]) })
              "
              :data-testid="`pedal-clear-${action}`"
              @click="clearAction(action)"
            >
              {{ t('perform.pedals.clear') }}
            </Button>
          </template>
        </div>
      </li>
    </ul>
  </div>
</template>
