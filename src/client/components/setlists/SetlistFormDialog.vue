<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { format, t } from '@/copy/en'
import { registerDirtyForm } from '@/editor/unsaved'

import { isRealCalendarDate } from '../../../shared/date'
import { LIMITS } from '../../../shared/limits'

const props = defineProps<{
  open: boolean
  mode: 'create' | 'edit'
  initialName?: string
  initialDate?: string | null
  initialNotes?: string | null
  saving?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  submit: [
    payload: { readonly name: string; readonly date: string | null; readonly notes: string | null },
  ]
}>()

const name = ref('')
const date = ref('')
const notes = ref('')
const submitted = ref(false)

function resetFromProps(): void {
  name.value = props.initialName ?? ''
  date.value = props.initialDate ?? ''
  notes.value = props.initialNotes ?? ''
  submitted.value = false
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) resetFromProps()
  },
  { immediate: true },
)

const dirty = computed(
  () =>
    props.open &&
    (name.value !== (props.initialName ?? '') ||
      date.value !== (props.initialDate ?? '') ||
      notes.value !== (props.initialNotes ?? '')),
)

const unregister = registerDirtyForm(() => dirty.value)
onScopeDispose(unregister)

const nameError = computed(() => {
  const trimmed = name.value.trim()
  if (trimmed === '') return t('setlist.form.nameRequired')
  if (trimmed.length > LIMITS.setlistName) {
    return format('setlist.form.nameTooLong', { max: LIMITS.setlistName })
  }
  return null
})

const dateError = computed(() => {
  const trimmed = date.value.trim()
  if (trimmed === '') return null
  return isRealCalendarDate(trimmed) ? null : t('setlist.form.dateInvalid')
})

const notesError = computed(() => {
  const trimmed = notes.value.trim()
  if (trimmed.length > LIMITS.setlistNotes) {
    return format('setlist.form.notesTooLong', { max: LIMITS.setlistNotes })
  }
  return null
})

function onSubmit(): void {
  submitted.value = true
  if (nameError.value !== null || dateError.value !== null || notesError.value !== null) return
  emit('submit', {
    name: name.value.trim(),
    date: date.value.trim() === '' ? null : date.value.trim(),
    notes: notes.value.trim() === '' ? null : notes.value.trim(),
  })
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent data-testid="setlist-form-dialog">
      <DialogHeader>
        <DialogTitle>
          {{
            props.mode === 'create' ? t('setlist.form.createTitle') : t('setlist.form.editTitle')
          }}
        </DialogTitle>
        <DialogDescription>{{ t('setlist.form.description') }}</DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-4" novalidate @submit.prevent="onSubmit">
        <FieldGroup>
          <Field :data-invalid="submitted && nameError !== null ? '' : undefined">
            <FieldLabel for="setlist-name-input">{{ t('setlist.form.name') }}</FieldLabel>
            <Input
              id="setlist-name-input"
              v-model="name"
              :maxlength="LIMITS.setlistName"
              :aria-invalid="submitted && nameError !== null ? 'true' : undefined"
              data-testid="setlist-name-input"
              required
            />
            <FieldError v-if="submitted && nameError !== null">{{ nameError }}</FieldError>
          </Field>

          <Field :data-invalid="submitted && dateError !== null ? '' : undefined">
            <FieldLabel for="setlist-date-input">{{ t('setlist.form.date') }}</FieldLabel>
            <Input
              id="setlist-date-input"
              v-model="date"
              type="date"
              :aria-invalid="submitted && dateError !== null ? 'true' : undefined"
              data-testid="setlist-date-input"
            />
            <FieldError v-if="submitted && dateError !== null">{{ dateError }}</FieldError>
          </Field>

          <Field :data-invalid="submitted && notesError !== null ? '' : undefined">
            <FieldLabel for="setlist-notes-input">{{ t('setlist.form.notes') }}</FieldLabel>
            <Textarea
              id="setlist-notes-input"
              v-model="notes"
              rows="3"
              :aria-invalid="submitted && notesError !== null ? 'true' : undefined"
              data-testid="setlist-notes-input"
            />
            <FieldError v-if="submitted && notesError !== null">{{ notesError }}</FieldError>
          </Field>
        </FieldGroup>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            :disabled="props.saving"
            @click="emit('update:open', false)"
          >
            {{ t('action.cancel') }}
          </Button>
          <Button type="submit" :disabled="props.saving" data-testid="setlist-form-submit">
            {{ t('setlist.form.save') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
