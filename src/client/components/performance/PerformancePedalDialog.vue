<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'

import PedalBindingsPanel from '@/components/performance/PedalBindingsPanel.vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { t } from '@/copy/en'
import { activePedalPreset, type PedalBindings } from '@/performance/pedals'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
  bindings: PedalBindings
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:bindings': [value: PedalBindings]
}>()

const panelRef = useTemplateRef('panelRef')
const capturing = ref(false)
const isDefault = computed(() => activePedalPreset(props.bindings) === 'standard')

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) capturing.value = false
  },
)

function onEscapeKeyDown(event: KeyboardEvent): void {
  if (capturing.value) {
    event.preventDefault()
  }
}

function onResetDefaults(): void {
  panelRef.value?.resetDefaults()
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent
      class="flex max-h-[85dvh] flex-col gap-3 p-4 sm:p-6"
      data-testid="perf-pedal-dialog"
      @escape-key-down="onEscapeKeyDown"
    >
      <DialogHeader class="shrink-0">
        <DialogTitle>{{ t('perform.pedals') }}</DialogTitle>
        <DialogDescription>{{ t('perform.pedalsDescription') }}</DialogDescription>
      </DialogHeader>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <PedalBindingsPanel
          ref="panelRef"
          :bindings="props.bindings"
          :active="props.open"
          @update:bindings="(next) => emit('update:bindings', next)"
          @capturing-change="(active) => (capturing = active)"
        />
      </div>

      <DialogFooter class="shrink-0 flex-row items-center justify-between gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          :disabled="readiness.resuming || isDefault"
          data-testid="pedal-reset-defaults"
          @click="onResetDefaults"
        >
          {{ t('perform.pedals.reset') }}
        </Button>
        <Button type="button" class="min-h-11 px-5" @click="emit('update:open', false)">
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
