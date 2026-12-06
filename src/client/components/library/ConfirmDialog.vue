<script setup lang="ts">
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui'

import { buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'

/**
 * A confirmation for destructive or leaving actions (B2 PLAN.md §6.2): focus is trapped, Escape
 * cancels, and Cancel takes initial focus. The body says exactly what happens.
 */
const open = defineModel<boolean>('open', { required: true })
defineProps<{ title: string; body: string; confirm: string; cancel?: string }>()
const emit = defineEmits<{ confirm: [] }>()
</script>

<template>
  <AlertDialogRoot v-model:open="open">
    <AlertDialogPortal>
      <AlertDialogOverlay class="fixed inset-0 z-40 bg-black/50" />
      <AlertDialogContent
        data-testid="confirm-dialog"
        class="fixed top-1/2 left-1/2 z-50 grid w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border bg-background p-6 shadow-lg"
      >
        <AlertDialogTitle class="text-lg font-semibold">{{ title }}</AlertDialogTitle>
        <AlertDialogDescription class="text-muted-foreground">{{ body }}</AlertDialogDescription>
        <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel :class="buttonVariants({ variant: 'outline' })">
            {{ cancel ?? t('action.cancel') }}
          </AlertDialogCancel>
          <AlertDialogAction :class="buttonVariants()" @click="emit('confirm')">
            {{ confirm }}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
