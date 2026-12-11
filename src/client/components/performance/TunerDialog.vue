<script setup lang="ts">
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
import type { TunerControllerOptions } from '@/performance/tuner-controller'
import type { TunerPresetId } from '@/performance/tuner-presets'

import TunerPanel from './TunerPanel.vue'

const props = defineProps<{
  open: boolean
  preset: TunerPresetId
  returnFocus?: () => HTMLElement | null
  controllerOptions?: TunerControllerOptions
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:preset': [preset: TunerPresetId]
}>()

function onCloseAutoFocus(event: Event): void {
  const target = props.returnFocus?.() ?? null
  if (target === null) return
  event.preventDefault()
  target.focus()
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(val) => emit('update:open', val)">
    <DialogContent
      class="max-h-[85dvh] overflow-y-auto sm:max-w-md"
      data-testid="tuner-dialog"
      @close-auto-focus="onCloseAutoFocus"
    >
      <DialogHeader>
        <DialogTitle>{{ t('tuner.title') }}</DialogTitle>
        <DialogDescription>{{ t('tuner.description') }}</DialogDescription>
      </DialogHeader>

      <TunerPanel
        :active="props.open"
        :preset="props.preset"
        :controller-options="props.controllerOptions"
        @update:preset="emit('update:preset', $event)"
      />

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          data-testid="tuner-close"
          @click="emit('update:open', false)"
        >
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
