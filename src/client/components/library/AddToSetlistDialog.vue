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
import { NativeSelect } from '@/components/ui/native-select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy'
import {
  addSongsToSetlist,
  type AddSongsToSetlistItem,
  type AddSongsToSetlistTarget,
} from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { useSetlists } from '@/setlists/use-setlists'
import { useReadinessStore } from '@/stores/readiness'

import { isRealCalendarDate } from '../../../shared/date'
import { LIMITS } from '../../../shared/limits'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  items: readonly AddSongsToSetlistItem[]
  targetsHidden?: boolean
  returnFocus?: () => HTMLElement | null
}>()

const emit = defineEmits<{
  added: [
    payload: {
      readonly setlistId: string
      readonly setlistName: string
      readonly addedCount: number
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
const allSetlists = useSetlists()

const activeSetlists = computed(() =>
  (allSetlists.value ?? [])
    .filter((item) => !(item.setlist.isArchived ?? false))
    .sort((a, b) => b.setlist.updatedAt - a.setlist.updatedAt),
)

const snapshot = ref<readonly AddSongsToSetlistItem[]>([])
const mode = ref<'existing' | 'new'>('existing')
const selectedSetlistId = ref('')
const newName = ref('')
const newDate = ref('')
const saving = ref(false)
const fieldError = ref<string | null>(null)
const dateError = ref<string | null>(null)
const formError = ref<string | null>(null)

const titleText = computed(() => {
  const count = snapshot.value.length
  return count === 1
    ? t('library.bulk.setlistDialogTitle.one')
    : format('library.bulk.setlistDialogTitle.other', { count })
})

watch(open, (isOpen) => {
  if (!isOpen) return
  snapshot.value = props.items.map((item) => ({ ...item }))
  fieldError.value = null
  dateError.value = null
  formError.value = null
  newName.value = ''
  newDate.value = ''
  if (activeSetlists.value.length > 0) {
    mode.value = 'existing'
    selectedSetlistId.value = activeSetlists.value[0]?.setlist.id ?? ''
  } else {
    mode.value = 'new'
    selectedSetlistId.value = ''
  }
})

watch(activeSetlists, (list) => {
  if (!open.value || mode.value !== 'existing') return
  if (list.length === 0) {
    mode.value = 'new'
    selectedSetlistId.value = ''
    return
  }
  if (!list.some((item) => item.setlist.id === selectedSetlistId.value)) {
    selectedSetlistId.value = list[0]?.setlist.id ?? ''
  }
})

function onModeChange(value: unknown): void {
  if (value !== 'existing' && value !== 'new') return
  mode.value = value
  fieldError.value = null
  dateError.value = null
  formError.value = null
}

async function focusField(id: string): Promise<void> {
  await nextTick()
  document.getElementById(id)?.focus()
}

async function onSubmit(): Promise<void> {
  if (!open.value || readiness.resuming || saving.value || props.targetsHidden) return
  fieldError.value = null
  dateError.value = null
  formError.value = null

  let target: AddSongsToSetlistTarget
  let setlistName: string

  if (mode.value === 'existing') {
    const chosen = activeSetlists.value.find((item) => item.setlist.id === selectedSetlistId.value)
    if (chosen === undefined) {
      fieldError.value = t('library.bulk.setlistMissing')
      await focusField('bulk-setlist-select')
      return
    }
    target = { kind: 'existing', setlistId: chosen.setlist.id }
    setlistName = chosen.setlist.name
  } else {
    const trimmed = newName.value.trim()
    if (trimmed.length === 0) {
      fieldError.value = t('setlist.form.nameRequired')
      await focusField('bulk-setlist-name')
      return
    }
    if (trimmed.length > LIMITS.setlistName) {
      fieldError.value = format('setlist.form.nameTooLong', { max: LIMITS.setlistName })
      await focusField('bulk-setlist-name')
      return
    }
    const trimmedDate = newDate.value.trim()
    if (trimmedDate !== '' && !isRealCalendarDate(trimmedDate)) {
      dateError.value = t('setlist.form.dateInvalid')
      await focusField('bulk-setlist-date')
      return
    }
    target = { kind: 'new', name: trimmed, date: trimmedDate === '' ? null : trimmedDate }
    setlistName = trimmed
  }

  const deps = owner.deps()
  if (deps === null) {
    formError.value = t(failureKey('stale'))
    return
  }

  saving.value = true
  try {
    const result = await addSongsToSetlist(deps, { target, items: snapshot.value })
    if (result.kind !== 'ok') {
      formError.value = t(failureKey(result.kind))
      return
    }
    const outcome = result.value
    if (outcome.kind === 'empty') {
      formError.value = t('library.bulk.noneAvailable')
      return
    }
    if (outcome.kind === 'limit-exceeded') {
      formError.value = format('library.bulk.setlistLimit', { max: outcome.max })
      return
    }
    open.value = false
    emit('added', {
      setlistId: outcome.setlistId,
      setlistName,
      addedCount: outcome.addedCount,
      skippedCount: outcome.skippedCount,
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent data-testid="add-to-setlist-dialog" @close-auto-focus="onCloseAutoFocus">
      <DialogHeader>
        <DialogTitle>{{ titleText }}</DialogTitle>
        <DialogDescription>{{ t('library.bulk.setlistDialogDescription') }}</DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-4" novalidate @submit.prevent="onSubmit">
        <ToggleGroup
          v-if="activeSetlists.length > 0"
          type="single"
          variant="filter"
          :model-value="mode"
          :aria-label="t('library.bulk.setlistModeLabel')"
          :inert="readiness.resuming"
          class="flex-wrap"
          @update:model-value="onModeChange"
        >
          <ToggleGroupItem value="existing" data-testid="add-setlist-mode-existing">
            {{ t('library.bulk.setlistModeExisting') }}
          </ToggleGroupItem>
          <ToggleGroupItem value="new" data-testid="add-setlist-mode-new">
            {{ t('library.bulk.setlistModeNew') }}
          </ToggleGroupItem>
        </ToggleGroup>
        <p v-else class="text-sm text-muted-foreground">
          {{ t('library.bulk.setlistNone') }}
        </p>

        <Field
          v-if="mode === 'existing' && activeSetlists.length > 0"
          :inert="readiness.resuming"
          :data-invalid="fieldError !== null ? 'true' : undefined"
        >
          <FieldLabel for="bulk-setlist-select">{{ t('library.bulk.setlistChoose') }}</FieldLabel>
          <NativeSelect
            id="bulk-setlist-select"
            data-testid="bulk-setlist-select"
            :disabled="readiness.resuming"
            :model-value="selectedSetlistId"
            :aria-invalid="fieldError !== null ? 'true' : undefined"
            :aria-describedby="fieldError !== null ? 'bulk-setlist-select-error' : undefined"
            @update:model-value="(value) => (selectedSetlistId = value ?? '')"
          >
            <option v-for="item in activeSetlists" :key="item.setlist.id" :value="item.setlist.id">
              {{ item.setlist.name }}
            </option>
          </NativeSelect>
          <FieldError v-if="fieldError" id="bulk-setlist-select-error">{{ fieldError }}</FieldError>
        </Field>

        <template v-else>
          <Field
            :inert="readiness.resuming"
            :data-invalid="fieldError !== null ? 'true' : undefined"
          >
            <FieldLabel for="bulk-setlist-name">{{ t('setlist.form.name') }}</FieldLabel>
            <Input
              id="bulk-setlist-name"
              v-model="newName"
              data-testid="bulk-setlist-name"
              :disabled="readiness.resuming"
              :aria-invalid="fieldError !== null ? 'true' : undefined"
              :aria-describedby="fieldError !== null ? 'bulk-setlist-name-error' : undefined"
            />
            <FieldError v-if="fieldError" id="bulk-setlist-name-error">{{ fieldError }}</FieldError>
          </Field>

          <Field
            :inert="readiness.resuming"
            :data-invalid="dateError !== null ? 'true' : undefined"
          >
            <FieldLabel for="bulk-setlist-date">{{ t('setlist.form.date') }}</FieldLabel>
            <Input
              id="bulk-setlist-date"
              v-model="newDate"
              type="date"
              data-testid="bulk-setlist-date"
              :disabled="readiness.resuming"
              :aria-invalid="dateError !== null ? 'true' : undefined"
              :aria-describedby="dateError !== null ? 'bulk-setlist-date-error' : undefined"
            />
            <FieldError v-if="dateError" id="bulk-setlist-date-error">{{ dateError }}</FieldError>
          </Field>
        </template>

        <p
          v-if="formError || targetsHidden"
          role="alert"
          class="text-sm text-destructive"
          data-testid="bulk-setlist-error"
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
            data-testid="bulk-setlist-submit"
          >
            {{ t('action.addToSetlist') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
