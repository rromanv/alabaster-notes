<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'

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
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Spinner } from '@/components/ui/spinner'
import { format, formatPlural, t } from '@/copy'
import type { LocalImportSnapshot } from '@/db/library/live'
import { importSetlistBundle } from '@/db/library/setlist-operations'
import { isSetlistHelperFilename } from '@/import/file-types'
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
import {
  buildSetlistHelperCommitPlan,
  parseSetlistHelperFile,
  previewSetlistHelperImport,
  SetlistHelperError,
  type ParsedSetlistHelper,
  type SetlistHelperPreview,
  type SetlistHelperRow,
  type SetlistHelperRowChoice,
} from '@/setlists/setlist-helper'
import { readImportSnapshot } from '@/setlists/use-setlists'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import { LIMITS, MAX_SETLIST_ENTRIES } from '../../../shared/limits'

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
const snapshot = shallowRef<LocalImportSnapshot | null>(null)

// Alabaster `.zip` bundle state
const parsed = shallowRef<ParsedSetlistBundle | null>(null)
const preview = shallowRef<SetlistImportPreview | null>(null)
const choices = ref<Record<string, ConflictChoice>>({})

// Setlist Helper `.csv` / `.html` state
const helperParsed = shallowRef<ParsedSetlistHelper | null>(null)
const helperPreview = shallowRef<SetlistHelperPreview | null>(null)
const helperSetlistName = ref('')
const helperChoices = ref<Record<number, SetlistHelperRowChoice>>({})

let readGeneration = 0

function reset(): void {
  readGeneration += 1
  reading.value = false
  committing.value = false
  errorText.value = null
  snapshot.value = null
  parsed.value = null
  preview.value = null
  choices.value = {}
  helperParsed.value = null
  helperPreview.value = null
  helperSetlistName.value = ''
  helperChoices.value = {}
}

watch(() => library.session, reset, { flush: 'sync' })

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
  if (error instanceof SetlistHelperError) {
    if (error.code === 'unsupportedFormat') return t('setlist.import.error.unsupportedFormat')
    if (error.code === 'tooLarge') return t('setlist.import.error.tooLarge')
    if (error.code === 'empty') return t('setlist.import.error.empty')
  }
  return t('setlist.import.error.invalid')
}

async function refreshPreview(gen: number): Promise<boolean> {
  if (parsed.value === null && helperParsed.value === null) return false
  const deps = owner.deps()
  snapshot.value = null
  preview.value = null
  helperPreview.value = null
  const local = deps && (await readImportSnapshot(deps))
  if (gen !== readGeneration) return false
  if (!local || owner.deps()?.session !== deps.session) {
    choices.value = {}
    helperChoices.value = {}
    errorText.value = t(failureKey('failed'))
    return false
  }
  snapshot.value = local

  if (parsed.value !== null) {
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

  if (helperParsed.value !== null) {
    const next = previewSetlistHelperImport(helperParsed.value, local)
    helperPreview.value = next
    if (helperSetlistName.value.trim() === '') {
      helperSetlistName.value = next.setlistName
    }
    const nextChoices: Record<number, SetlistHelperRowChoice> = {}
    for (const item of next.items) {
      const existing = helperChoices.value[item.index]
      if (existing !== undefined) {
        if (existing.kind === 'reuse' && !next.songOptions.some((s) => s.id === existing.songId)) {
          nextChoices[item.index] =
            item.matchedSongId !== null
              ? { kind: 'reuse', songId: item.matchedSongId }
              : { kind: 'new-song' }
        } else {
          nextChoices[item.index] = existing
        }
      } else {
        nextChoices[item.index] =
          item.matchedSongId !== null
            ? { kind: 'reuse', songId: item.matchedSongId }
            : { kind: 'new-song' }
      }
    }
    helperChoices.value = nextChoices
    return true
  }

  return false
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
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.zip')) {
      const bundle = await parseSetlistBundleFile(file)
      if (gen !== readGeneration) return
      parsed.value = bundle
      await refreshPreview(gen)
    } else if (isSetlistHelperFilename(file.name) !== null) {
      const parsedHelper = await parseSetlistHelperFile(file, t('setlist.import.title'))
      if (gen !== readGeneration) return
      helperParsed.value = parsedHelper
      helperSetlistName.value = parsedHelper.setlistName
      await refreshPreview(gen)
    } else {
      errorText.value = t('setlist.import.error.unsupportedFormat')
    }
  } catch (error: unknown) {
    if (gen !== readGeneration) return
    errorText.value = errorMessageFor(error)
  } finally {
    if (gen === readGeneration) reading.value = false
  }
}

const helperIncludedCount = computed(() => {
  if (helperPreview.value === null) return 0
  return helperPreview.value.items.filter(
    (item) => (helperChoices.value[item.index]?.kind ?? 'new-song') !== 'skip',
  ).length
})

const canCommit = computed(() => {
  if (reading.value || committing.value || readiness.resuming) return false
  if (preview.value !== null) return true
  if (helperPreview.value !== null) {
    return helperIncludedCount.value > 0 && helperSetlistName.value.trim() !== ''
  }
  return false
})

async function onCommit(): Promise<void> {
  if (!canCommit.value || snapshot.value === null) return
  const deps = owner.deps()
  if (deps === null) {
    reset()
    errorText.value = t(failureKey('stale'))
    return
  }
  const gen = readGeneration
  committing.value = true
  errorText.value = null
  try {
    const plan =
      parsed.value !== null
        ? buildSetlistImportPlan(
            parsed.value,
            snapshot.value,
            new Map<string, ConflictChoice>(Object.entries(choices.value)),
            t('setlist.importedSuffix'),
          )
        : helperParsed.value !== null && helperPreview.value !== null
          ? buildSetlistHelperCommitPlan(
              helperParsed.value,
              helperPreview.value,
              snapshot.value,
              new Map<number, SetlistHelperRowChoice>(
                Object.entries(helperChoices.value).map(([idx, val]) => [Number(idx), val]),
              ),
              {
                setlistName: helperSetlistName.value,
                defaultArrangementName: t('name.original'),
              },
            )
          : null
    if (plan === null) return

    const result = await importSetlistBundle(deps, plan)
    if (gen !== readGeneration || owner.deps()?.session !== deps.session) return
    if (result.kind === 'ok') {
      emit('imported', result.value)
      emit('update:open', false)
      return
    }
    if (result.kind === 'changed') {
      if (await refreshPreview(gen)) errorText.value = t('setlist.import.stale')
      return
    }
    if (result.kind === 'stale') reset()
    errorText.value = t(failureKey(result.kind))
  } finally {
    if (gen === readGeneration) committing.value = false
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

function serializeHelperChoice(choice: SetlistHelperRowChoice | undefined): string {
  if (choice === undefined || choice.kind === 'new-song') return 'new'
  if (choice.kind === 'skip') return 'skip'
  return `reuse:${choice.songId}`
}

function onHelperChoiceUpdate(index: number, raw: string): void {
  if (raw === 'new') {
    helperChoices.value = { ...helperChoices.value, [index]: { kind: 'new-song' } }
  } else if (raw === 'skip') {
    helperChoices.value = { ...helperChoices.value, [index]: { kind: 'skip' } }
  } else if (raw.startsWith('reuse:')) {
    helperChoices.value = {
      ...helperChoices.value,
      [index]: { kind: 'reuse', songId: raw.slice('reuse:'.length) },
    }
  }
}

function keyCapoBadge(row: SetlistHelperRow): string | null {
  if (row.key !== null && row.capo !== null) {
    return format('setlist.import.keyCapoBadge', { key: row.key, capo: row.capo })
  }
  if (row.key !== null) return format('setlist.import.keyBadge', { key: row.key })
  if (row.capo !== null) return format('setlist.import.capoBadge', { capo: row.capo })
  return null
}
</script>

<template>
  <Dialog :open="props.open" @update:open="onDialogOpenChange">
    <DialogContent
      class="flex max-h-[85dvh] flex-col"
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

        <div
          v-else-if="helperPreview"
          class="flex flex-col gap-3"
          data-testid="setlist-helper-preview"
        >
          <div class="flex flex-col gap-2 rounded-lg border bg-card p-3">
            <Field>
              <FieldLabel for="setlist-helper-name">{{
                t('setlist.import.setlistName')
              }}</FieldLabel>
              <Input
                id="setlist-helper-name"
                v-model="helperSetlistName"
                :maxlength="LIMITS.setlistName"
                :disabled="committing || readiness.resuming"
                class="min-h-11"
                data-testid="setlist-helper-name"
              />
            </Field>
            <p class="text-sm text-muted-foreground tabular-nums">
              {{
                format('setlist.import.helperSummary', {
                  included: helperIncludedCount,
                  total: helperPreview.items.length,
                })
              }}
            </p>
            <p v-if="helperPreview.truncatedCount > 0" class="text-sm text-muted-foreground">
              {{
                formatPlural(
                  helperPreview.truncatedCount,
                  { one: 'setlist.import.truncated.one', other: 'setlist.import.truncated.other' },
                  { limit: MAX_SETLIST_ENTRIES },
                )
              }}
            </p>
          </div>

          <ul class="flex flex-col gap-2">
            <li
              v-for="item in helperPreview.items"
              :key="item.index"
              class="flex flex-col gap-2 rounded-lg border bg-card p-3"
              data-testid="setlist-helper-item"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex min-w-0 flex-col gap-0.5">
                  <span class="font-medium wrap-anywhere">{{ item.row.title }}</span>
                  <span v-if="item.row.artist" class="text-xs text-muted-foreground wrap-anywhere">
                    {{ item.row.artist }}
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <Badge v-if="keyCapoBadge(item.row) !== null" variant="outline" class="font-mono">
                    {{ keyCapoBadge(item.row) }}
                  </Badge>
                  <Badge
                    :variant="
                      (helperChoices[item.index]?.kind ?? item.status) === 'reuse'
                        ? 'secondary'
                        : 'outline'
                    "
                  >
                    {{
                      (helperChoices[item.index]?.kind ?? item.status) === 'reuse'
                        ? t('setlist.import.status.reuse')
                        : (helperChoices[item.index]?.kind ?? item.status) === 'skip'
                          ? t('setlist.import.status.skip')
                          : t('setlist.import.status.new')
                    }}
                  </Badge>
                </div>
              </div>

              <NativeSelect
                class="min-h-11"
                :disabled="committing || readiness.resuming"
                :model-value="serializeHelperChoice(helperChoices[item.index])"
                :aria-label="format('setlist.import.helperChoice.label', { title: item.row.title })"
                data-testid="setlist-helper-choice"
                @update:model-value="(val) => onHelperChoiceUpdate(item.index, String(val))"
              >
                <option
                  v-if="item.matchedSongId !== null && item.matchedSongTitle !== null"
                  :value="`reuse:${item.matchedSongId}`"
                >
                  {{
                    format('setlist.import.helperChoice.reuse', { title: item.matchedSongTitle })
                  }}
                </option>
                <option value="new">{{ t('setlist.import.helperChoice.new') }}</option>
                <option
                  v-for="opt in helperPreview.songOptions.filter(
                    (song) => song.id !== item.matchedSongId,
                  )"
                  :key="opt.id"
                  :value="`reuse:${opt.id}`"
                >
                  {{ format('setlist.import.helperChoice.pick', { title: opt.title }) }}
                </option>
                <option value="skip">{{ t('setlist.import.helperChoice.skip') }}</option>
              </NativeSelect>
            </li>
          </ul>
        </div>
      </div>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          :disabled="committing"
          @click="emit('update:open', false)"
        >
          {{ t('action.cancel') }}
        </Button>
        <Button
          type="button"
          class="min-h-11"
          :disabled="!canCommit"
          data-testid="setlist-import-confirm"
          @click="onCommit"
        >
          {{ t('setlist.import.confirm') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
