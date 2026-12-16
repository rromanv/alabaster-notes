<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { format, t } from '@/copy'
import { addTagToSongs } from '@/db/library/operations'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { useReadinessStore } from '@/stores/readiness'

import { LIMITS } from '../../../shared/limits'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  songIds: readonly string[]
  targetsHidden?: boolean
  existingTags: readonly string[]
  returnFocus?: () => HTMLElement | null
}>()

const emit = defineEmits<{
  tagged: [
    payload: {
      readonly tag: string
      readonly taggedCount: number
      readonly alreadyTaggedCount: number
      readonly missingCount: number
      readonly skippedCount: number
    },
  ]
}>()

function onCloseAutoFocus(event: Event): void {
  const target = props.returnFocus?.() ?? null
  if (target === null) return
  event.preventDefault()
  target.focus()
}

const owner = useOwnerSession()
const readiness = useReadinessStore()

const snapshot = ref<readonly string[]>([])
const label = ref('')
const saving = ref(false)
const fieldError = ref<string | null>(null)
const formError = ref<string | null>(null)

const titleText = computed(() => {
  const count = snapshot.value.length
  return count === 1
    ? t('library.bulk.tagDialogTitle.one')
    : format('library.bulk.tagDialogTitle.other', { count })
})

watch(open, (isOpen) => {
  if (!isOpen) return
  snapshot.value = [...props.songIds]
  label.value = ''
  fieldError.value = null
  formError.value = null
})

function pickExisting(tag: string): void {
  label.value = tag
  fieldError.value = null
  formError.value = null
}

async function focusInput(): Promise<void> {
  await nextTick()
  document.getElementById('bulk-tag-input')?.focus()
}

async function onSubmit(): Promise<void> {
  if (!open.value || readiness.resuming || saving.value || props.targetsHidden) return
  fieldError.value = null
  formError.value = null

  const trimmed = label.value.trim()
  if (trimmed.length === 0) {
    fieldError.value = t('library.bulk.tagEmpty')
    await focusInput()
    return
  }
  if (trimmed.length > LIMITS.tag) {
    fieldError.value = format('library.bulk.tagTooLong', { max: LIMITS.tag })
    await focusInput()
    return
  }

  const deps = owner.deps()
  if (deps === null) {
    formError.value = t(failureKey('stale'))
    return
  }

  saving.value = true
  try {
    const result = await addTagToSongs(deps, snapshot.value, trimmed)
    if (result.kind !== 'ok') {
      formError.value = t(failureKey(result.kind))
      return
    }
    open.value = false
    emit('tagged', {
      tag: trimmed,
      taggedCount: result.value.taggedCount,
      alreadyTaggedCount: result.value.alreadyTaggedCount,
      missingCount: result.value.missingCount,
      skippedCount: result.value.skippedCount,
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent data-testid="bulk-tag-dialog" @close-auto-focus="onCloseAutoFocus">
      <DialogHeader>
        <DialogTitle>{{ titleText }}</DialogTitle>
        <DialogDescription>{{ t('library.bulk.tagDialogDescription') }}</DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-4" novalidate @submit.prevent="onSubmit">
        <Field :inert="readiness.resuming" :data-invalid="fieldError !== null ? 'true' : undefined">
          <FieldLabel for="bulk-tag-input">{{ t('library.bulk.tagLabel') }}</FieldLabel>
          <Input
            id="bulk-tag-input"
            v-model="label"
            data-testid="bulk-tag-input"
            :disabled="readiness.resuming"
            :placeholder="t('library.bulk.tagPlaceholder')"
            :aria-invalid="fieldError !== null ? 'true' : undefined"
            :aria-describedby="fieldError !== null ? 'bulk-tag-field-error' : undefined"
          />
          <FieldError v-if="fieldError" id="bulk-tag-field-error">{{ fieldError }}</FieldError>
        </Field>

        <div v-if="existingTags.length > 0" :inert="readiness.resuming" class="flex flex-col gap-2">
          <span class="text-sm font-medium text-muted-foreground">
            {{ t('library.bulk.tagExisting') }}
          </span>
          <div class="flex flex-wrap gap-2">
            <Button
              v-for="tag in existingTags"
              :key="tag"
              type="button"
              variant="outline"
              class="h-auto max-w-full min-h-11 py-2 text-left wrap-anywhere whitespace-normal"
              @click="pickExisting(tag)"
            >
              {{ tag }}
            </Button>
          </div>
        </div>

        <p
          v-if="formError || targetsHidden"
          role="alert"
          class="text-sm text-destructive"
          data-testid="bulk-tag-error"
        >
          {{ targetsHidden ? t('library.search.changed') : formError }}
        </p>

        <DialogFooter>
          <Button type="button" variant="outline" :disabled="saving" @click="open = false">
            {{ t('action.cancel') }}
          </Button>
          <Button
            type="submit"
            :disabled="!open || readiness.resuming || saving || targetsHidden"
            data-testid="bulk-tag-submit"
          >
            {{ t('action.addTag') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
