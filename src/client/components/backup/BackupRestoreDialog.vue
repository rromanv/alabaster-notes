<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue'

import {
  buildBackupRestorePlan,
  type BackupConflictStrategy,
  type BackupRestoreMode,
  type BackupRestoreOptions,
} from '@/backup/plan'
import type { ParsedBackup } from '@/backup/schema'
import ArchivedConflicts from './ArchivedConflicts.vue'
import { backupErrorCopy, useBackupExport } from '@/backup/use-backup-export'
import LiveRegion from '@/components/LiveRegion.vue'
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
import { format, formatDateTime, t } from '@/copy'
import { restoreBackup } from '@/db/library/backup-operations'
import { readBackupRestoreSnapshot, type BackupRestoreSnapshot } from '@/db/library/live'
import { ACCOUNT_LOCK } from '@/db/library/access'
import { checkIdentity } from '@/db/library/writes'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

const MAX_CONFLICT_ITEMS_SHOWN = 5

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ restored: [withEvidence: boolean] }>()

const { ownerKey, partial, prepareBackup, onBackupHanded, resetCoverage } = useBackupExport()
const account = useAccountStore()
const readiness = useReadinessStore()
const owner = useOwnerSession()

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const reading = ref(false)
const committing = ref(false)
const errorText = ref<string | null>(null)
const refreshed = ref(false)
const parsed = shallowRef<ParsedBackup | null>(null)
const snapshot = shallowRef<BackupRestoreSnapshot | null>(null)
const mode = ref<BackupRestoreMode>('merge')
const conflictStrategy = ref<BackupConflictStrategy>('keep-both')
const restorePreferences = ref(false)
const includeUnresolvedEdits = ref(false)
const includeArchivedConflicts = ref<boolean>()
const showAllConflicts = ref(false)
let readGeneration = 0
let previewOwnerKey: string | null = null

const options = computed<BackupRestoreOptions>(() => ({
  mode: mode.value,
  conflictStrategy: conflictStrategy.value,
  restorePreferences: restorePreferences.value,
  includeUnresolvedEdits: includeUnresolvedEdits.value,
  includeArchivedConflicts: includeArchivedConflicts.value,
  recoveredSuffix: t('backup.archived.recoveredSuffix'),
  copySuffix: t('backup.copySuffix'),
  draftSuffix: t('backup.draftSuffix'),
}))

const reviewed = computed(() => {
  if (parsed.value === null || snapshot.value === null) return null
  return buildBackupRestorePlan(parsed.value, snapshot.value, options.value)
})
const preview = computed(() => reviewed.value?.preview ?? null)

const cleanupMessage = computed(() => {
  const pending = preview.value?.pendingDeletion
  if (pending) {
    const tag = pending.label
    return pending.type === 'tag'
      ? format('backup.restore.pendingTagDelete', { tag })
      : format('backup.restore.pendingLinkDelete', { tag })
  }
  const reason = preview.value?.replaceBlocker
  if (reason === 'duplicateTags') return t('backup.restore.duplicateTags')
  if (reason === 'duplicateTagLinks') return t('backup.restore.duplicateTagLinks')
  const tag = preview.value?.displacedTag
  if (tag != null) return format('backup.restore.tagIdentityConflict', { tag })
  return null
})
const conflictMessage = computed(() => {
  if (preview.value?.blockedByTagConflict) return t('backup.restore.tagConflict')
  if (reviewed.value?.tagBlocked && !cleanupMessage.value) return t('backup.restore.protectedTags')
  return null
})
const blockerId = computed(() =>
  cleanupMessage.value
    ? 'backup-replace-cleanup'
    : conflictMessage.value
      ? 'backup-tag-conflict'
      : undefined,
)
const blocked = computed(() => blockerId.value !== undefined)

const formattedExportDate = computed(() => {
  const raw = preview.value?.exportedAt
  if (raw === undefined) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return formatDateTime(date)
})

const isReplaceDestructive = computed(
  () => preview.value !== null && !preview.value.localEmpty && mode.value === 'replace',
)

const effectTotals = computed(() => {
  const eff = preview.value?.effect
  if (eff === undefined) return { added: 0, updated: 0, removed: 0 }
  return {
    added:
      eff.songsAdded +
      eff.arrangementsAdded +
      eff.setlistsAdded +
      eff.entriesAdded +
      eff.tagsAdded +
      eff.songTagsAdded,
    updated:
      eff.songsUpdated +
      eff.arrangementsUpdated +
      eff.setlistsUpdated +
      eff.entriesUpdated +
      eff.tagsUpdated,
    removed:
      eff.songsRemoved +
      eff.arrangementsRemoved +
      eff.setlistsRemoved +
      eff.entriesRemoved +
      eff.tagsRemoved +
      eff.songTagsRemoved,
  }
})

const restoreNotice = computed(() => {
  if (!refreshed.value || blocked.value || preview.value === null) return errorText.value
  return noChanges.value ? t('backup.restore.staleNoChanges') : t('backup.restore.stalePreview')
})

const visibleConflictItems = computed(() => {
  const all = preview.value?.conflicts.items ?? []
  return showAllConflicts.value ? all : all.slice(0, MAX_CONFLICT_ITEMS_SHOWN)
})
const noChanges = computed(() => {
  const { added, updated, removed } = effectTotals.value
  const plan = reviewed.value
  return (
    plan !== null && !added && !updated && !removed && !plan.preferences && !plan.evidence?.length
  )
})
const totalConflictItems = computed(() => preview.value?.conflicts.items.length ?? 0)
const hasOverflowConflicts = computed(() => totalConflictItems.value > MAX_CONFLICT_ITEMS_SHOWN)

function reset(): void {
  resetCoverage()
  readGeneration += 1
  previewOwnerKey = null
  reading.value = false
  committing.value = false
  errorText.value = null
  refreshed.value = false
  parsed.value = null
  snapshot.value = null
  mode.value = 'merge'
  conflictStrategy.value = 'keep-both'
  restorePreferences.value = false
  includeUnresolvedEdits.value = false
  includeArchivedConflicts.value = undefined
  showAllConflicts.value = false
}

let releaseSyncPause: (() => void) | null = null
watch(
  open,
  (isOpen) => {
    if (isOpen) {
      reset()
      releaseSyncPause ??= account.pauseAutoSync()
    } else {
      reset()
      releaseSyncPause?.()
      releaseSyncPause = null
    }
  },
  { immediate: true },
)
watch(
  ownerKey,
  () => {
    if (!open.value) return
    reset()
    open.value = false
  },
  { flush: 'sync' },
)
onScopeDispose(() => {
  readGeneration += 1
  releaseSyncPause?.()
  releaseSyncPause = null
})

function onDismissAttempt(event: Event): void {
  if (committing.value) event.preventDefault()
}

function chooseFile(): void {
  if (reading.value || committing.value || readiness.resuming) return
  fileInput.value?.click()
}

function mapBackupError(error: unknown): string {
  const code =
    error !== null && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined
  if (code === 'setlistBundle') return t('backup.restore.error.setlistBundle')
  if (code === 'chartsExport') return t('backup.restore.error.chartsExport')
  if (code === 'unsupportedVersion') return t('backup.restore.error.unsupportedVersion')
  if (code === 'notZip') return t('backup.restore.error.notZip')
  if (code === 'tooLarge' || code === 'tooManyEntries') return t('backup.restore.error.tooLarge')
  return t('backup.restoreRejected')
}

async function readLocalSnapshot(gen: number): Promise<boolean> {
  const originOwner = ownerKey.value
  const deps = owner.deps()
  previewOwnerKey = null
  snapshot.value = null
  if (deps === null || originOwner === null) {
    errorText.value = t('backup.restoreRejected')
    return false
  }
  const { access, session } = deps
  const read = async () => {
    const db = await checkIdentity(access, session)
    const result = await readBackupRestoreSnapshot(db, session)
    if (access.library()?.db !== db) throw new Error('Restore storage changed')
    return result
  }
  const snap =
    access.locks === undefined
      ? await read()
      : await access.locks.request(ACCOUNT_LOCK, { mode: 'shared' }, read)
  if (gen !== readGeneration || ownerKey.value !== originOwner) return false
  snapshot.value = snap
  previewOwnerKey = originOwner
  return true
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const originOwner = ownerKey.value
  if (file === undefined || committing.value || readiness.resuming || originOwner === null) return
  reset()
  const gen = readGeneration
  reading.value = true
  try {
    const { parseBackupFile } = await import('@/backup/archive')
    const data = await parseBackupFile(file)
    if (gen !== readGeneration || ownerKey.value !== originOwner) return
    parsed.value = data
    if (!(await readLocalSnapshot(gen))) return
    // Defaults per PLAN.md §2.4 & §3: preferences checked on empty library, unresolved drafts checked when present.
    const nextPreview = preview.value
    restorePreferences.value = nextPreview !== null && nextPreview.localEmpty
    includeUnresolvedEdits.value = (nextPreview?.backupCounts.unresolvedEdits ?? 0) > 0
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
  if (readiness.resuming) return
  if (value === 'replace' && snapshot.value?.fresh && !parsed.value?.recovery) return
  if (value === 'merge' || value === 'replace') {
    mode.value = value
  }
}

watch(
  [mode, includeArchivedConflicts, conflictStrategy, includeUnresolvedEdits, restorePreferences],
  async () => {
    if (reading.value || committing.value || !preview.value) return
    await nextTick()
    if (blockerId.value) document.getElementById(blockerId.value)?.focus()
    else if (noChanges.value) document.getElementById('backup-no-changes')?.focus()
  },
)

async function refreshPreview(gen: number, pending: boolean) {
  includeArchivedConflicts.value = false
  restorePreferences.value = false
  includeUnresolvedEdits.value = false
  conflictStrategy.value = 'keep-both'
  try {
    if (!(await readLocalSnapshot(gen))) return
    if (pending && !blocked.value) errorText.value = t('backup.restoreRejected')
    else refreshed.value = true
  } catch {
    if (gen === readGeneration) errorText.value = t('backup.restoreRejected')
  } finally {
    await nextTick()
    if (gen === readGeneration)
      document.getElementById(blockerId.value ?? 'backup-restore-error')?.focus()
  }
}

async function retryPreview() {
  if (!parsed.value || snapshot.value || reading.value || committing.value || readiness.resuming)
    return
  const gen = readGeneration
  reading.value = true
  errorText.value = null
  mode.value = 'merge'
  await refreshPreview(gen, false)
  if (gen === readGeneration) reading.value = false
}

async function onCommit(): Promise<void> {
  if (
    parsed.value === null ||
    snapshot.value === null ||
    blocked.value ||
    noChanges.value ||
    committing.value ||
    reading.value ||
    readiness.resuming
  ) {
    return
  }
  const deps = owner.deps()
  if (deps === null || previewOwnerKey === null || previewOwnerKey !== ownerKey.value) {
    errorText.value = t('backup.restoreRejected')
    return
  }
  const gen = readGeneration
  committing.value = true
  errorText.value = null
  refreshed.value = false
  try {
    const plan = reviewed.value
    if (!plan || plan.tagBlocked) return
    const result = await restoreBackup(deps, plan)
    if (gen !== readGeneration) return
    if (result.kind === 'ok') {
      emit('restored', !!plan.evidence?.length)
      open.value = false
      return
    }
    if (result.kind === 'changed') {
      const pending = result.reason === 'pending-child'
      if (!pending && (snapshot.value.fresh || snapshot.value.partialBackup)) mode.value = 'merge'
      await refreshPreview(gen, pending)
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
      class="max-h-[90dvh] overflow-y-auto"
      :class="{ 'sm:max-w-3xl': preview?.archived.length }"
      data-testid="backup-restore-dialog"
      @escape-key-down="onDismissAttempt"
      @pointer-down-outside="onDismissAttempt"
      @interact-outside="onDismissAttempt"
    >
      <DialogHeader>
        <DialogTitle>{{ t('backup.restore.title') }}</DialogTitle>
        <DialogDescription>{{ t('backup.restore.description') }}</DialogDescription>
      </DialogHeader>

      <div class="flex min-w-0 flex-col gap-4" :inert="readiness.resuming">
        <div class="flex flex-wrap items-center gap-2">
          <input
            ref="fileInput"
            type="file"
            accept=".zip,application/zip"
            class="hidden"
            tabindex="-1"
            aria-hidden="true"
            :disabled="reading || committing || readiness.resuming"
            data-testid="backup-file-input"
            @change="onFileChange"
          />
          <Button
            variant="outline"
            :disabled="reading || committing || readiness.resuming"
            data-testid="backup-choose-file"
            @click="chooseFile"
          >
            <Spinner v-if="reading" />
            {{
              preview === null ? t('backup.restore.chooseFile') : t('backup.restore.chooseAnother')
            }}
          </Button>
        </div>

        <LiveRegion
          id="backup-restore-error"
          tabindex="-1"
          role="alert"
          :text="restoreNotice"
          :class="
            restoreNotice
              ? 'rounded-lg border border-destructive/50 bg-card p-3 text-sm leading-relaxed'
              : undefined
          "
          data-testid="backup-restore-error"
        />
        <Button
          v-if="parsed && !snapshot && !reading"
          variant="outline"
          data-testid="backup-retry-preview"
          :disabled="committing || readiness.resuming"
          @click="retryPreview"
          >{{ t('action.tryAgain') }}</Button
        >

        <LiveRegion
          id="backup-tag-conflict"
          tabindex="-1"
          role="alert"
          :text="conflictMessage"
          :class="
            conflictMessage
              ? 'rounded-lg border border-destructive/50 p-3 text-sm wrap-anywhere'
              : undefined
          "
          data-testid="backup-tag-conflict"
        />
        <template v-if="preview !== null">
          <div
            class="flex flex-col gap-1 rounded-lg border bg-muted/30 p-3 text-sm"
            data-testid="backup-preview-summary"
          >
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
              :disabled="committing || readiness.resuming"
              :model-value="mode"
              aria-labelledby="backup-mode-label"
              data-testid="backup-restore-mode"
              @update:model-value="onModeChange"
            >
              <ToggleGroupItem
                value="merge"
                data-testid="backup-mode-merge"
                :aria-describedby="mode === 'merge' ? blockerId : undefined"
              >
                {{ t('backup.restore.mode.merge') }}
              </ToggleGroupItem>
              <ToggleGroupItem
                v-if="!snapshot?.fresh || parsed?.recovery"
                value="replace"
                data-testid="backup-mode-replace"
                :aria-describedby="mode === 'replace' ? blockerId : undefined"
              >
                {{ t('backup.restore.mode.replace') }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <LiveRegion
            id="backup-replace-cleanup"
            tabindex="-1"
            role="alert"
            :text="cleanupMessage"
            :class="
              cleanupMessage
                ? 'rounded-lg border border-destructive/50 bg-card p-3 text-sm leading-relaxed wrap-anywhere'
                : undefined
            "
          />
          <Alert
            v-if="isReplaceDestructive && !cleanupMessage"
            role="alert"
            class="flex flex-col gap-3 border-destructive/50"
            data-testid="backup-replace-warning"
          >
            <p class="text-sm font-medium">{{ t('backup.restore.replaceWarningTitle') }}</p>
            <p class="text-sm leading-relaxed text-muted-foreground">
              {{
                format('backup.restore.replaceWarningBody', {
                  songs: preview.localCounts.songs,
                  arrangements: preview.localCounts.arrangements,
                  setlists: preview.localCounts.setlists,
                  tags: preview.localCounts.tags,
                })
              }}
            </p>
            <p v-if="account.outbox > 0" class="text-sm leading-relaxed text-muted-foreground">
              {{
                account.outbox === 1
                  ? t('backup.restore.replaceUnsynced.one')
                  : format('backup.restore.replaceUnsynced.other', { count: account.outbox })
              }}
            </p>
            <p
              v-if="partial || snapshot?.partialBackup"
              data-testid="replace-partial-backup"
              class="text-sm leading-relaxed"
            >
              {{ t('backup.partialReplace') }}
            </p>
            <ExportPanel
              :label="
                t(
                  partial || snapshot?.partialBackup
                    ? 'backup.partialFirst'
                    : 'action.exportBackupFirst',
                )
              "
              :prepare="prepareBackup"
              :owner-key="ownerKey"
              :error-copy="backupErrorCopy"
              :disabled="readiness.resuming"
              @handed="onBackupHanded"
            />
          </Alert>

          <Field v-if="mode === 'merge' && preview.conflicts.total > 0">
            <FieldLabel id="backup-conflict-heading" for="backup-conflict-select">
              {{
                preview.conflicts.total === 1
                  ? t('backup.restore.conflictsLabel.one')
                  : format('backup.restore.conflictsLabel.other', {
                      count: preview.conflicts.total,
                    })
              }}
            </FieldLabel>
            <ul
              v-if="visibleConflictItems.length > 0"
              id="backup-conflict-list"
              tabindex="0"
              aria-labelledby="backup-conflict-heading"
              class="max-h-48 list-disc overflow-y-auto pl-5 text-sm text-muted-foreground"
              data-testid="backup-conflict-list"
            >
              <li v-for="(item, idx) in visibleConflictItems" :key="`conflict-${idx}`">
                {{ item.label }}
              </li>
            </ul>
            <Button
              v-if="hasOverflowConflicts"
              type="button"
              variant="ghost"
              class="self-start px-2 text-sm underline"
              :disabled="readiness.resuming"
              aria-controls="backup-conflict-list"
              :aria-expanded="showAllConflicts ? 'true' : 'false'"
              data-testid="backup-conflicts-toggle"
              @click="showAllConflicts = !showAllConflicts"
            >
              {{
                showAllConflicts
                  ? t('backup.restore.showFewerConflicts')
                  : format('backup.restore.showAllConflicts', { count: totalConflictItems })
              }}
            </Button>
            <NativeSelect
              id="backup-conflict-select"
              v-model="conflictStrategy"
              :disabled="committing || readiness.resuming"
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
                :disabled="committing || readiness.resuming"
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
                :disabled="committing || readiness.resuming"
                data-testid="backup-restore-unresolved"
              />
              <span>
                {{
                  preview.backupCounts.unresolvedEdits === 1
                    ? t('backup.restore.includeUnresolved.one')
                    : format('backup.restore.includeUnresolved.other', {
                        count: preview.backupCounts.unresolvedEdits,
                      })
                }}
              </span>
            </label>
          </div>

          <p v-if="reviewed?.evidence?.length" class="text-sm">
            {{ t('backup.archived.evidence') }}
          </p>
          <ArchivedConflicts
            v-if="parsed && preview.archived.length"
            :manifest="parsed.manifest"
            :preview="preview"
            :disabled="committing || readiness.resuming"
            @include="includeArchivedConflicts = $event"
          />
          <div
            v-if="!blocked"
            class="flex flex-col gap-1 text-sm text-muted-foreground"
            data-testid="backup-preview-effect"
          >
            <p v-if="noChanges" id="backup-no-changes" tabindex="-1">
              {{ t('backup.archived.noChanges') }}
            </p>
            <p class="font-medium text-foreground">
              {{
                format('backup.restore.effectSummary', {
                  added: effectTotals.added,
                  updated: effectTotals.updated,
                  removed: effectTotals.removed,
                })
              }}
            </p>
            <p class="text-xs leading-relaxed">
              {{
                format('backup.restore.effectDetail', {
                  songsAdded: preview.effect.songsAdded,
                  songsUpdated: preview.effect.songsUpdated,
                  songsRemoved: preview.effect.songsRemoved,
                  arrAdded: preview.effect.arrangementsAdded,
                  arrUpdated: preview.effect.arrangementsUpdated,
                  arrRemoved: preview.effect.arrangementsRemoved,
                  setlistsAdded: preview.effect.setlistsAdded,
                  setlistsUpdated: preview.effect.setlistsUpdated,
                  setlistsRemoved: preview.effect.setlistsRemoved,
                  entriesAdded: preview.effect.entriesAdded,
                  entriesUpdated: preview.effect.entriesUpdated,
                  entriesRemoved: preview.effect.entriesRemoved,
                  tagsAdded: preview.effect.tagsAdded,
                  tagsUpdated: preview.effect.tagsUpdated,
                  tagsRemoved: preview.effect.tagsRemoved,
                  linksAdded: preview.effect.songTagsAdded,
                  linksRemoved: preview.effect.songTagsRemoved,
                })
              }}
            </p>
          </div>
        </template>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="committing" @click="open = false">
          {{ noChanges && !blocked ? t('action.done') : t('action.cancel') }}
        </Button>
        <Button
          v-if="preview !== null && !blocked && !noChanges"
          :variant="isReplaceDestructive ? 'destructive' : 'default'"
          :disabled="committing || reading || readiness.resuming"
          :aria-busy="committing ? 'true' : undefined"
          data-testid="backup-restore-confirm"
          @click="onCommit"
        >
          <Spinner v-if="committing" />
          {{
            isReplaceDestructive ? t('backup.restore.confirmReplace') : t('backup.restore.confirm')
          }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
