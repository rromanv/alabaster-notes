<script setup lang="ts">
import {
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { ref, watch } from 'vue'

import { Button, buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'

/** Renames an arrangement (B2 PLAN.md §4.4): 1–120 characters. */
const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ name: string }>()
const emit = defineEmits<{ rename: [name: string] }>()

const value = ref(props.name)
watch(open, (isOpen) => {
  if (isOpen) value.value = props.name
})
const valid = (text: string) => text.trim().length > 0 && text.trim().length <= 120

function submit(): void {
  if (!valid(value.value)) return
  emit('rename', value.value.trim())
  open.value = false
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-black/50" />
      <DialogContent
        :aria-describedby="undefined"
        class="fixed top-1/2 left-1/2 z-50 grid w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border bg-background p-6 shadow-lg"
      >
        <DialogTitle class="text-lg font-semibold">{{ t('rename.title') }}</DialogTitle>
        <form class="flex flex-col gap-4" @submit.prevent="submit">
          <label class="flex flex-col gap-1">
            <span class="text-sm font-medium">{{ t('rename.label') }}</span>
            <input
              v-model="value"
              maxlength="120"
              class="min-h-11 rounded-md border bg-background px-3"
            />
          </label>
          <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose :class="buttonVariants({ variant: 'outline' })">
              {{ t('action.cancel') }}
            </DialogClose>
            <Button type="submit" :disabled="!valid(value)">{{ t('action.rename') }}</Button>
          </div>
        </form>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
