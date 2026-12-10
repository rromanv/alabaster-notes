<script setup lang="ts">
import { ref, watch } from 'vue'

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
import type { PedalBindings } from '@/performance/pedals'

const props = defineProps<{
  open: boolean
  bindings: PedalBindings
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:bindings': [value: PedalBindings]
}>()

const capturing = ref(false)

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
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent
      class="max-h-[85dvh] overflow-y-auto"
      data-testid="perf-pedal-dialog"
      @escape-key-down="onEscapeKeyDown"
    >
      <DialogHeader>
        <DialogTitle>{{ t('perform.pedals') }}</DialogTitle>
        <DialogDescription>{{ t('perform.pedalsDescription') }}</DialogDescription>
      </DialogHeader>

      <PedalBindingsPanel
        :bindings="props.bindings"
        :active="props.open"
        @update:bindings="(next) => emit('update:bindings', next)"
        @capturing-change="(active) => (capturing = active)"
      />

      <DialogFooter>
        <Button type="button" class="min-h-11" @click="emit('update:open', false)">
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
