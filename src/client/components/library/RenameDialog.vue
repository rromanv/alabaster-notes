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

import { LIMITS } from '../../../shared/limits'

/** Renames an arrangement (B2 PLAN.md §4.4): 1 to `LIMITS.arrangementName` characters. */
const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ name: string }>()
const emit = defineEmits<{ rename: [name: string] }>()

const value = ref(props.name)
const attempted = ref(false)
watch(open, (isOpen) => {
  if (!isOpen) return
  value.value = props.name
  attempted.value = false
})
const errorOf = (text: string): CopyKey | null =>
  text.trim() === ''
    ? 'rename.error.empty'
    : text.trim().length > LIMITS.arrangementName
      ? 'form.error.tooLong'
      : null

/** An invalid Rename moves focus to the name, so its error is announced (MR F10). */
async function submit(): Promise<void> {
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
    <DialogContent data-testid="rename-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('rename.title') }}</DialogTitle>
        <DialogDescription>{{ t('rename.description') }}</DialogDescription>
      </DialogHeader>
      <form class="flex flex-col gap-6" novalidate @submit.prevent="submit">
        <Field :data-invalid="attempted && errorOf(value) !== null ? 'true' : undefined">
          <FieldLabel for="rename-name">{{ t('rename.label') }}</FieldLabel>
          <Input
            id="rename-name"
            v-model="value"
            :maxlength="LIMITS.arrangementName"
            :aria-invalid="attempted && errorOf(value) !== null ? 'true' : undefined"
            :aria-describedby="attempted && errorOf(value) !== null ? 'rename-error' : undefined"
          />
          <FieldError v-if="attempted && errorOf(value) !== null" id="rename-error">
            {{ t(errorOf(value) ?? 'rename.error.empty') }}
          </FieldError>
        </Field>
        <DialogFooter>
          <DialogClose :class="buttonVariants({ variant: 'outline' })">
            {{ t('action.cancel') }}
          </DialogClose>
          <Button type="submit">{{ t('action.rename') }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
