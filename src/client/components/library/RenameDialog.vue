<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

import { Button, buttonVariants } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { t, type CopyKey } from '@/copy/en'
import { useReadinessStore } from '@/stores/readiness'

import { LIMITS } from '../../../shared/limits'

const readiness = useReadinessStore()

/**
 * Renames an arrangement (B2 PLAN.md §4.4): 1 to `LIMITS.arrangementName` characters. The chart
 * editor's sections panel reuses it with its own words and checks (B3 PLAN.md §7.1).
 */
const open = defineModel<boolean>('open', { required: true })
const props = withDefaults(
  defineProps<{
    name: string
    title?: CopyKey
    label?: CopyKey
    description?: CopyKey
    max?: number
    empty?: CopyKey
    /** An extra check: the error to show for a name that can't be used, or null. */
    check?: (name: string) => CopyKey | null
    /** Optional element to focus when closed (e.g. a dropdown trigger whose menu item unmounted). */
    returnFocus?: () => HTMLElement | null
  }>(),
  {
    title: 'rename.title',
    label: 'rename.label',
    description: 'rename.description',
    max: LIMITS.arrangementName,
    empty: 'rename.error.empty',
    check: () => null,
    returnFocus: undefined,
  },
)
const emit = defineEmits<{ rename: [name: string] }>()

function onCloseAutoFocus(event: Event): void {
  const target = props.returnFocus?.() ?? null
  if (target === null) return
  event.preventDefault()
  target.focus()
}

const value = ref(props.name)
const attempted = ref(false)
watch(open, (isOpen) => {
  if (!isOpen) return
  value.value = props.name
  attempted.value = false
})
const errorOf = (text: string): CopyKey | null =>
  text.trim() === ''
    ? props.empty
    : text.trim().length > props.max
      ? 'form.error.tooLong'
      : props.check(text)

/** An invalid Rename moves focus to the name, so its error is announced (MR F10). */
async function submit(): Promise<void> {
  if (readiness.resuming) return
  attempted.value = true
  if (errorOf(value.value) !== null) {
    await nextTick()
    document.getElementById('rename-name')?.focus()
    return
  }
  emit('rename', value.value.trim())
  open.value = false
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent data-testid="rename-dialog" @close-auto-focus="onCloseAutoFocus">
      <DialogHeader>
        <DialogTitle>{{ t(props.title) }}</DialogTitle>
        <DialogDescription>{{ t(props.description) }}</DialogDescription>
      </DialogHeader>
      <form class="flex flex-col gap-6" novalidate @submit.prevent="submit">
        <Field
          :inert="readiness.resuming"
          :data-invalid="attempted && errorOf(value) !== null ? 'true' : undefined"
        >
          <FieldLabel for="rename-name">{{ t(props.label) }}</FieldLabel>
          <Input
            id="rename-name"
            v-model="value"
            :disabled="readiness.resuming"
            :maxlength="props.max"
            :aria-invalid="attempted && errorOf(value) !== null ? 'true' : undefined"
            :aria-describedby="attempted && errorOf(value) !== null ? 'rename-error' : undefined"
          />
          <FieldError v-if="attempted && errorOf(value) !== null" id="rename-error">
            {{ t(errorOf(value) ?? props.empty) }}
          </FieldError>
        </Field>
        <DialogFooter>
          <DialogClose :class="buttonVariants({ variant: 'outline' })">
            {{ t('action.cancel') }}
          </DialogClose>
          <Button type="submit" :disabled="readiness.resuming">{{ t('action.rename') }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
