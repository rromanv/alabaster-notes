<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'

import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect } from '@/components/ui/native-select'
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy/en'
import type { LocalImportSnapshot } from '@/db/library/live'
import { importSetlistBundle } from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import {
  buildSetlistImportPlan,
  parseSetlistBundleFile,
  previewSetlistImport,
  SetlistBundleError,
  type ConflictChoice,
  type ParsedSetlistBundle,
  type SetlistImportPreview,
} from '@/setlists/bundle'
import { readImportSnapshot } from '@/setlists/use-setlists'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  'update:open': [value: boolean]
  imported: [setlistId: string]
}>()

const library = useLibraryStore()
const readiness = useReadinessStore()
const owner = useOwnerSession()

const reading = ref(false)
const committing = ref(false)
const errorText = ref<string | null>(null)
const parsed = shallowRef<ParsedSetlistBundle | null>(null)
const snapshot = shallowRef<LocalImportSnapshot | null>(null)
const preview = shallowRef<SetlistImportPreview | null>(null)
const choices = ref<Record<string, ConflictChoice>>({})
let readGeneration = 0

function reset(): void {
  readGeneration += 1
  reading.value = false
  committing.value = false
  errorText.value = null
  parsed.value = null
  snapshot.value = null
  preview.value = null
  choices.value = {}
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) reset()
    else readGeneration += 1
  },
)

function errorMessageFor(error: unknown): string {
  if (error instanceof SetlistBundleError) {
    if (error.code === 'notZip') return t('setlist.import.error.notZip')
    if (error.code === 'tooLarge' || error.code === 'tooManyEntries') {
      return t('setlist.import.error.tooLarge')
    }
  }
  return t('setlist.import.error.invalid')
}

async function refreshPreview(gen: number): Promise<boolean> {
  if (parsed.value === null) return false
  const local = await readImportSnapshot(library)
  if (gen !== readGeneration) return false
  if (local === null) {
    errorText.value = t(failureKey('failed'))
    return false
  }
  snapshot.value = local
  const next = previewSetlistImport(parsed.value, local)
  preview.value = next
  const nextChoices: Record<string, ConflictChoice> = {}
  for (const item of next.items) {
    if (item.status === 'conflict') {
      nextChoices[item.bundleArrangementId] =
        choices.value[item.bundleArrangementId] ?? 'import-as-new'
    }
  }
  choices.value = nextChoices
  return true
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file === undefined || committing.value || readiness.resuming) return
  reset()
  const gen = readGeneration
  reading.value = true
  try {
    const bundle = await parseSetlistBundleFile(file)
    if (gen !== readGeneration) return
    parsed.value = bundle
    await refreshPreview(gen)
  } catch (error: unknown) {
    if (gen !== readGeneration) return
    errorText.value = errorMessageFor(error)
  } finally {
    if (gen === readGeneration) reading.value = false
  }
}

async function onCommit(): Promise<void> {
  if (
    parsed.value === null ||
    snapshot.value === null ||
    committing.value ||
    reading.value ||
    readiness.resuming
  ) {
    return
  }
  const deps = owner.deps()
  if (deps === null) {
    errorText.value = t(failureKey('stale'))
    return
  }
  const gen = readGeneration
  committing.value = true
  errorText.value = null
  try {
    const choiceMap = new Map<string, ConflictChoice>(Object.entries(choices.value))
    const plan = buildSetlistImportPlan(
      parsed.value,
      snapshot.value,
      choiceMap,
      t('setlist.importedSuffix'),
    )
    const result = await importSetlistBundle(deps, plan)
    if (result.kind === 'ok') {
      emit('imported', result.value)
      emit('update:open', false)
      return
    }
    if (gen !== readGeneration) return
    if (result.kind === 'changed') {
      await refreshPreview(gen)
      if (gen === readGeneration) errorText.value = t('setlist.import.stale')
      return
    }
    errorText.value = t(failureKey(result.kind))
  } finally {
    committing.value = false
  }
}

function onDialogOpenChange(value: boolean): void {
  if (committing.value && !value) return
  emit('update:open', value)
}

function preventWhileCommitting(event: Event): void {
  if (committing.value) event.preventDefault()
}

function summaryText(info: SetlistImportPreview): string {
  const entries =
    info.entryCount === 1
      ? t('setlist.import.entryCount.one')
      : format('setlist.import.entryCount.other', { count: info.entryCount })
  const charts =
    info.items.length === 1
      ? t('setlist.import.chartCount.one')
      : format('setlist.import.chartCount.other', { count: info.items.length })
  return `${entries} · ${charts}`
}

function missingText(count: number): string {
  return count === 1
    ? t('setlist.import.missingNotice.one')
    : format('setlist.import.missingNotice.other', { count })
}

function statusCopy(status: 'reuse' | 'conflict' | 'attach-to-song' | 'new-song'): string {
  switch (status) {
    case 'reuse':
      return t('setlist.import.status.reuse')
    case 'attach-to-song':
      return t('setlist.import.status.attach')
    case 'new-song':
      return t('setlist.import.status.new')
    case 'conflict':
      return t('setlist.import.status.conflict')
  }
}
</script>

<template>
  <Dialog :open="props.open" @update:open="onDialogOpenChange">
    <DialogContent
      class="max-h-[85dvh] flex flex-col"
      data-testid="setlist-import-dialog"
      @escape-key-down="preventWhileCommitting"
      @pointer-down-outside="preventWhileCommitting"
      @interact-outside="preventWhileCommitting"
    >
      <DialogHeader>
        <DialogTitle>{{ t('setlist.import.title') }}</DialogTitle>
        <DialogDescription>{{ t('setlist.import.description') }}</DialogDescription>
      </DialogHeader>

      <div
        class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1"
        :inert="readiness.resuming"
      >
        <Field>
          <FieldLabel for="setlist-bundle-file">{{ t('setlist.import.chooseFile') }}</FieldLabel>
          <input
            id="setlist-bundle-file"
            type="file"
            accept=".zip,application/zip"
            :disabled="reading || committing || readiness.resuming"
            class="min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50"
            data-testid="setlist-import-input"
            @change="onFileChange"
          />
        </Field>

        <div v-if="reading" class="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          <span>{{ t('setlist.import.reading') }}</span>
        </div>

        <Alert
          v-if="errorText"
          role="alert"
          variant="destructive"
          data-testid="setlist-import-error"
        >
          <p>{{ errorText }}</p>
        </Alert>

        <div v-if="preview" class="flex flex-col gap-3" data-testid="setlist-import-preview">
          <div class="flex flex-col gap-1 rounded-lg border bg-card p-3">
            <p class="font-semibold">{{ preview.setlistName }}</p>
            <p class="text-sm text-muted-foreground">
              {{ summaryText(preview) }}
            </p>
            <p v-if="preview.importedCopy" class="text-sm text-muted-foreground">
              {{ t('setlist.import.copyNotice') }}
            </p>
            <p v-if="preview.missingEntries > 0" class="text-sm text-muted-foreground">
              {{ missingText(preview.missingEntries) }}
            </p>
          </div>

          <ul v-if="preview.items.length > 0" class="flex flex-col gap-2">
            <li
              v-for="item in preview.items"
              :key="item.bundleArrangementId"
              class="flex flex-col gap-2 rounded-lg border bg-card p-3"
              data-testid="setlist-import-item"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-medium">{{ `${item.songTitle} · ${item.arrangementName}` }}</span>
                <Badge :variant="item.status === 'conflict' ? 'outline' : 'secondary'">
                  {{ statusCopy(item.status) }}
                </Badge>
              </div>
              <NativeSelect
                v-if="item.status === 'conflict'"
                :disabled="committing || readiness.resuming"
                :model-value="choices[item.bundleArrangementId] ?? 'import-as-new'"
                :aria-label="`${item.songTitle} · ${item.arrangementName}`"
                data-testid="setlist-import-choice"
                @update:model-value="
                  (val) => {
                    if (val === 'import-as-new' || val === 'use-existing') {
                      choices[item.bundleArrangementId] = val
                    }
                  }
                "
              >
                <option value="import-as-new">{{ t('setlist.import.choice.new') }}</option>
                <option value="use-existing">{{ t('setlist.import.choice.existing') }}</option>
              </NativeSelect>
            </li>
          </ul>
        </div>
      </div>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          :disabled="committing"
          @click="emit('update:open', false)"
        >
          {{ t('action.cancel') }}
        </Button>
        <Button
          type="button"
          :disabled="preview === null || reading || committing || readiness.resuming"
          data-testid="setlist-import-confirm"
          @click="onCommit"
        >
          {{ t('setlist.import.confirm') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
