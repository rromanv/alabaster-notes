<script setup lang="ts">
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { buttonVariants } from '@/components/ui/button'
import { t } from '@/copy/en'

/**
 * A confirmation for destructive or leaving actions (B2 PLAN.md §6.2): focus is trapped, Escape
 * cancels, and Cancel takes initial focus. The body says exactly what happens. Only an action
 * that can't be undone uses the destructive style (MR F17).
 */
const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  title: string
  body: string
  confirm: string
  cancel?: string
  destructive?: boolean
  /** Optional element to focus when closed without navigating (e.g. a dropdown trigger). */
  returnFocus?: () => HTMLElement | null
}>()
const emit = defineEmits<{ confirm: [] }>()

function onCloseAutoFocus(event: Event): void {
  const target = props.returnFocus?.() ?? null
  if (target === null) return
  event.preventDefault()
  target.focus()
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent data-testid="confirm-dialog" @close-auto-focus="onCloseAutoFocus">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ title }}</AlertDialogTitle>
        <AlertDialogDescription>{{ body }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ cancel ?? t('action.cancel') }}</AlertDialogCancel>
        <AlertDialogAction
          :class="destructive ? buttonVariants({ variant: 'destructive' }) : undefined"
          @click="emit('confirm')"
        >
          {{ confirm }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
