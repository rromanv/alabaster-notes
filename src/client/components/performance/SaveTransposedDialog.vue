<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { Alert } from '@/components/ui/alert'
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
import { t } from '@/copy/en'
import { useReadinessStore } from '@/stores/readiness'

import { LIMITS } from '../../../shared/limits'

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
  suggestedName: string
  saving?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: [name: string]
}>()

const name = ref('')
const submitted = ref(false)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      name.value = props.suggestedName
      submitted.value = false
    }
  },
  { immediate: true },
)

const nameError = computed(() => {
  const trimmed = name.value.trim()
  if (trimmed === '') return t('rename.error.empty')
  return null
})

function onSubmit(): void {
  if (readiness.resuming) return
  submitted.value = true
  if (nameError.value !== null) return
  emit('confirm', name.value.trim())
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent data-testid="perf-save-transposed-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('perform.saveAsArrangement') }}</DialogTitle>
        <DialogDescription>{{ t('perform.saveAsArrangementDescription') }}</DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-4" novalidate @submit.prevent="onSubmit">
        <Alert v-if="props.error" role="alert" variant="destructive" data-testid="perf-save-error">
          <p>{{ props.error }}</p>
        </Alert>

        <FieldGroup :inert="readiness.resuming">
          <Field :data-invalid="submitted && nameError !== null ? '' : undefined">
            <FieldLabel for="perf-new-arr-name">
              {{ t('perform.saveAsArrangementName') }}
            </FieldLabel>
            <Input
              id="perf-new-arr-name"
              v-model="name"
              :disabled="readiness.resuming"
              :maxlength="LIMITS.arrangementName"
              :aria-invalid="submitted && nameError !== null ? 'true' : undefined"
              data-testid="perf-new-arr-name"
              required
            />
            <FieldError v-if="submitted && nameError !== null">{{ nameError }}</FieldError>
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
          <Button
            type="submit"
            :disabled="props.saving || readiness.resuming"
            data-testid="perf-save-transposed-confirm"
          >
            {{ t('perform.saveAsArrangementConfirm') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
