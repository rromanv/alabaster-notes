<script setup lang="ts">
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue'

import {
  buildBackupRestorePlan,
  previewBackupRestore,
  type BackupConflictStrategy,
  type BackupRestoreMode,
  type BackupRestoreOptions,
  type BackupRestorePreview,
} from '@/backup/plan'
import type { ParsedBackup } from '@/backup/schema'
import ExportPanel from '@/components/library/ExportPanel.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy/en'
import { restoreBackup } from '@/db/library/backup-operations'
import {
  readBackupRestoreSnapshot,
  readFullBackupSnapshot,
  type BackupRestoreSnapshot,
} from '@/db/library/live'
import { writePreference } from '@/db/library/preferences'
import { snapshotUnresolvedDrafts } from '@/editor/unsaved'
import type { PreparedFile } from '@/export/download'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ restored: [] }>()

const library = useLibraryStore()
const account = useAccountStore()
const owner = useOwnerSession()

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const reading = ref(false)
const committing = ref(false)
const errorText = ref<string | null>(null)
const parsed = shallowRef<ParsedBackup | null>(null)
const snapshot = shallowRef<BackupRestoreSnapshot | null>(null)
const mode = ref<BackupRestoreMode>('merge')
const conflictStrategy = ref<BackupConflictStrategy>('keep-both')
const restorePreferences = ref(false)
const includeUnresolvedEdits = ref(false)
let readGeneration = 0
let backupExportSession: { readonly userId: string; readonly libraryId: string } | null = null

const ownerKey = computed(() => {
  const session = library.session
  return session === null ? null : `${session.userId}:${session.libraryId}`
})

const options = computed<BackupRestoreOptions>(() => ({
  mode: mode.value,
  conflictStrategy: conflictStrategy.value,
  restorePreferences: restorePreferences.value,
  includeUnresolvedEdits: includeUnresolvedEdits.value,
  copySuffix: t('backup.copySuffix'),
  draftSuffix: t('backup.draftSuffix'),
}))

const preview = computed<BackupRestorePreview | null>(() => {
  if (parsed.value === null || snapshot.value === null) return null
  return previewBackupRestore(parsed.value, snapshot.value, options.value)
})

const formattedExportDate = computed(() => {
  const raw = preview.value?.exportedAt
  if (raw === undefined) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
})

const isReplaceDestructive = computed(
  () => preview.value !== null && !preview.value.localEmpty && mode.value === 'replace',
)

function reset(): void {
  readGeneration += 1
  reading.value = false
  committing.value = false
  errorText.value = null
  parsed.value = null
  snapshot.value = null
  mode.value = 'merge'
  conflictStrategy.value = 'keep-both'
  restorePreferences.value = false
  includeUnresolvedEdits.value = false
}

watch(open, (isOpen) => {
  if (isOpen) reset()
  else readGeneration += 1
})

function onDismissAttempt(event: Event): void {
  if (committing.value) event.preventDefault()
}

function chooseFile(): void {
  if (reading.value || committing.value) return
  fileInput.value?.click()
}

function mapBackupError(error: unknown): string {
  const code =
    error !== null && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined
  if (code === 'setlistBundle') return t('backup.restore.error.setlistBundle')
  if (code === 'unsupportedVersion') return t('backup.restore.error.unsupportedVersion')
  if (code === 'notZip') return t('backup.restore.error.notZip')
  if (code === 'tooLarge' || code === 'tooManyEntries') return t('backup.restore.error.tooLarge')
  return t('backup.restoreRejected')
}

async function readLocalSnapshot(gen: number): Promise<boolean> {
  const db = library.access()?.library()?.db ?? null
  if (db === null) {
    errorText.value = t(failureKey('failed'))
    return false
  }
  const snap = await readBackupRestoreSnapshot(db)
  if (gen !== readGeneration) return false
  snapshot.value = snap
  return true
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file === undefined || committing.value) return
  reset()
  const gen = readGeneration
  reading.value = true
  try {
    const { parseBackupFile } = await import('@/backup/archive')
    const data = await parseBackupFile(file)
    if (gen !== readGeneration) return
    parsed.value = data
    if (!(await readLocalSnapshot(gen))) return
    // Default preferences checkbox: checked on empty library, unchecked on merge (C2 PLAN.md §3).
    const nextPreview = preview.value
    restorePreferences.value = nextPreview !== null && nextPreview.localEmpty
  } catch (error: unknown) {
    if (gen !== readGeneration) return
    parsed.value = null
    snapshot.value = null
    errorText.value = mapBackupError(error)
  } finally {
    if (gen === readGeneration) reading.value = false
  }
}

function onModeChange(value: unknown): void {
  if (value === 'merge' || value === 'replace') {
    mode.value = value
  }
}

async function prepareBackupBeforeReplace(): Promise<PreparedFile | null> {
  const access = library.access()
  const session = library.session
  if (access === null || session === null) return null
  backupExportSession = { userId: session.userId, libraryId: session.libraryId }
  const [{ exportFullBackup }, full] = await Promise.all([
    import('@/backup/archive'),
    readFullBackupSnapshot(access, session),
  ])
  const result = await exportFullBackup(full, {
    fallbackName: t('name.untitled'),
    appVersion: __APP_VERSION__,
    unresolvedDrafts: snapshotUnresolvedDrafts(session),
  })
  return result.file
}

async function onReplaceBackupHanded(): Promise<void> {
  const access = library.access()
  const session = library.session
  if (
    access === null ||
    session === null ||
    backupExportSession === null ||
    backupExportSession.userId !== session.userId ||
    backupExportSession.libraryId !== session.libraryId
  ) {
    return
  }
  await writePreference(access, session, 'backup.lastExportedAt', Date.now())
}

async function onCommit(): Promise<void> {
  if (parsed.value === null || snapshot.value === null || committing.value || reading.value) return
  const deps = owner.deps()
  if (deps === null) {
    errorText.value = t(failureKey('stale'))
    return
  }
  const gen = readGeneration
  committing.value = true
  errorText.value = null
  try {
    const plan = buildBackupRestorePlan(parsed.value, snapshot.value, options.value)
    const result = await restoreBackup(deps, plan)
    if (gen !== readGeneration) return
    if (result.kind === 'ok') {
      emit('restored')
      open.value = false
      return
    }
    if (result.kind === 'changed') {
      await readLocalSnapshot(gen)
      errorText.value = t('backup.restore.stalePreview')
      return
    }
    if (result.kind === 'storage-full') {
      errorText.value = t(failureKey('storage-full'))
      return
    }
    errorText.value = t('backup.restoreRejected')
  } catch {
    if (gen === readGeneration) errorText.value = t('backup.restoreRejected')
  } finally {
    if (gen === readGeneration) committing.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
      data-testid="backup-restore-dialog"
      @escape-key-down="onDismissAttempt"
      @pointer-down-outside="onDismissAttempt"
      @interact-outside="onDismissAttempt"
    >
      <DialogHeader>
        <DialogTitle>{{ t('backup.restore.title') }}</DialogTitle>
        <DialogDescription>{{ t('backup.restore.description') }}</DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <input
            ref="fileInput"
            type="file"
            accept=".zip,application/zip"
            class="sr-only"
            data-testid="backup-file-input"
            @change="onFileChange"
          />
          <Button
            variant="outline"
            :disabled="reading || committing"
            data-testid="backup-choose-file"
            @click="chooseFile"
          >
            <Spinner v-if="reading" />
            {{ preview === null ? t('backup.restore.chooseFile') : t('backup.restore.chooseAnother') }}
          </Button>
        </div>

        <Alert v-if="errorText" role="alert" data-testid="backup-restore-error">
          <p class="text-sm leading-relaxed">{{ errorText }}</p>
        </Alert>

        <template v-if="preview !== null">
          <div class="flex flex-col gap-1 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="backup-preview-summary">
            <p class="font-medium">
              {{ format('backup.restore.exportedDate', { date: formattedExportDate }) }}
            </p>
            <p class="text-muted-foreground">
              {{
                format('backup.restore.counts', {
                  songs: preview.backupCounts.songs,
                  arrangements: preview.backupCounts.arrangements,
                  setlists: preview.backupCounts.setlists,
                  tags: preview.backupCounts.tags,
                })
              }}
            </p>
          </div>

          <div v-if="!preview.localEmpty" class="flex flex-col gap-2">
            <span id="backup-mode-label" class="text-sm font-medium">
              {{ t('backup.restore.modeLabel') }}
            </span>
            <ToggleGroup
              type="single"
              variant="filter"
              :model-value="mode"
              aria-labelledby="backup-mode-label"
              data-testid="backup-restore-mode"
              @update:model-value="onModeChange"
            >
              <ToggleGroupItem value="merge" data-testid="backup-mode-merge">
                {{ t('backup.restore.mode.merge') }}
              </ToggleGroupItem>
              <ToggleGroupItem value="replace" data-testid="backup-mode-replace">
                {{ t('backup.restore.mode.replace') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <Alert
            v-if="isReplaceDestructive"
            role="alert"
            class="flex flex-col gap-3 border-destructive/50"
            data-testid="backup-replace-warning"
          >
            <p class="text-sm font-medium">{{ t('backup.restore.replaceWarningTitle') }}</p>
            <p class="text-sm leading-relaxed text-muted-foreground">
              {{
                format('backup.restore.replaceWarningBody', {
                  songs: preview.localCounts.songs,
                  setlists: preview.localCounts.setlists,
                })
              }}
            </p>
            <p v-if="account.outbox > 0" class="text-sm leading-relaxed text-muted-foreground">
              {{ format('backup.restore.replaceUnsynced', { count: account.outbox }) }}
            </p>
            <ExportPanel
              :label="t('action.exportBackupFirst')"
              :prepare="prepareBackupBeforeReplace"
              :owner-key="ownerKey"
              :error-copy="t('backup.creationFailed')"
              @handed="onReplaceBackupHanded"
            />
          </Alert>

          <Field v-if="mode === 'merge' && preview.conflicts.total > 0">
            <FieldLabel for="backup-conflict-select">
              {{ format('backup.restore.conflictsLabel', { count: preview.conflicts.total }) }}
            </FieldLabel>
            <NativeSelect
              id="backup-conflict-select"
              v-model="conflictStrategy"
              data-testid="backup-conflict-strategy"
            >
              <option value="keep-both">{{ t('backup.restore.conflict.keepBoth') }}</option>
              <option value="keep-existing">{{ t('backup.restore.conflict.keepExisting') }}</option>
              <option value="replace-existing">
                {{ t('backup.restore.conflict.replaceExisting') }}
              </option>
            </NativeSelect>
          </Field>

          <div class="flex flex-col gap-1">
            <label
              v-if="preview.preferenceCount > 0"
              class="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
            >
              <Checkbox
                v-model="restorePreferences"
                data-testid="backup-restore-preferences"
              />
              <span>{{ t('backup.restore.includePreferences') }}</span>
            </label>
            <label
              v-if="preview.backupCounts.unresolvedEdits > 0"
              class="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
            >
              <Checkbox
                v-model="includeUnresolvedEdits"
                data-testid="backup-restore-unresolved"
              />
              <span>
                {{
                  format('backup.restore.includeUnresolved', {
                    count: preview.backupCounts.unresolvedEdits,
                  })
                }}
              </span>
            </label>
          </div>

          <p class="text-sm text-muted-foreground" data-testid="backup-preview-effect">
            {{
              format('backup.restore.effectSummary', {
                added: preview.effect.songsAdded + preview.effect.setlistsAdded,
                updated: preview.effect.songsUpdated + preview.effect.setlistsUpdated,
                removed: preview.effect.songsRemoved + preview.effect.setlistsRemoved,
              })
            }}
          </p>
        </template>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="committing" @click="open = false">
          {{ t('action.cancel') }}
        </Button>
        <Button
          v-if="preview !== null"
          :variant="isReplaceDestructive ? 'destructive' : 'default'"
          :disabled="committing || reading"
          :aria-busy="committing ? 'true' : undefined"
          data-testid="backup-restore-confirm"
          @click="onCommit"
        >
          <Spinner v-if="committing" />
          {{ isReplaceDestructive ? t('backup.restore.confirmReplace') : t('backup.restore.confirm') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
