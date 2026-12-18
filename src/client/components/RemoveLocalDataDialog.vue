<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'

import { backupErrorCopy, useBackupExport } from '@/backup/use-backup-export'
import type { RemoveLocalOutcome } from '@/bootstrap/runner'
import LiveRegion from '@/components/LiveRegion.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy'
import {
  beginConfirmedSwitch,
  checkpoint,
  confirmedSwitchRunning,
  flushAll,
  hasDirtyForms,
  recoveriesOfOwner,
  unsavedEditors,
  type OpenEditor,
} from '@/editor/unsaved'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

/**
 * Destructive Remove Local Data confirmation dialog (C2 PLAN.md §2.5, §3, AUTH-06).
 * Hosted in `AppShell` outside `:key="songbookKey"` so clearing `account.profile` mid-removal
 * never unmounts the dialog before `'blocked'` / `'failed'` / **Retry Removal** feedback renders.
 */
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ removed: [] }>()

const account = useAccountStore()
const readiness = useReadinessStore()
const library = useLibraryStore()

interface Shown {
  readonly from: string | null
  readonly libraryId: string | null
  readonly email: string
  readonly outboxCount: number | null
  readonly outboxToken: string | null
  readonly partialBackup?: boolean
  readonly retained?: boolean
  readonly recoveryCount: number
  readonly dirtyForms: boolean
}

const shown = ref<Shown>({
  from: null,
  libraryId: null,
  email: '',
  outboxCount: 0,
  outboxToken: '',
  recoveryCount: 0,
  dirtyForms: false,
})
const unsaved = ref<{ readonly editor: OpenEditor; readonly conflict: boolean }[]>([])
const checking = ref(false)
const removing = ref(false)
const retrying = ref(false)
const errorText = ref<string | null>(null)
const draftTooLargeHit = ref(false)
let checked = ''
let prepareGen = 0
const { ownerKey, partial, prepareBackup, onBackupHanded, resetCoverage } = useBackupExport()
const incompleteBackup = computed(() => shown.value.partialBackup || partial.value)

const hasUnsyncedWork = computed(
  () =>
    incompleteBackup.value ||
    (shown.value.outboxCount !== null && shown.value.outboxCount > 0) ||
    unsaved.value.length > 0 ||
    shown.value.recoveryCount > 0 ||
    shown.value.dirtyForms,
)

const showRetryPending = computed(() => account.pendingDeletion && account.profile === null)

function onDismissAttempt(event: Event): void {
  if (removing.value) event.preventDefault()
}

function focusAfterRemoval(): void {
  const target = document.getElementById('settings-heading') ?? document.getElementById('main')
  target?.focus()
}

async function completeRemoval(): Promise<void> {
  account.removedNotice = t('account.remove.done')
  emit('removed')
  open.value = false
  await nextTick()
  focusAfterRemoval()
}

async function prepare(): Promise<void> {
  const gen = ++prepareGen
  resetCoverage()
  checking.value = true
  errorText.value = null
  draftTooLargeHit.value = false
  const initialProfile = account.profile
  shown.value = {
    from: initialProfile?.userId ?? null,
    libraryId: initialProfile?.libraryId ?? null,
    email: initialProfile?.email ?? '',
    outboxCount: 0,
    outboxToken: '',
    recoveryCount: 0,
    dirtyForms: false,
  }
  try {
    await flushAll()
    if (gen !== prepareGen) return
    const profile = account.profile
    const tokenInfo = profile === null ? { count: 0, token: '' } : await account.readOutboxToken()
    if (gen !== prepareGen) return
    const owner = profile === null ? null : { userId: profile.userId, libraryId: profile.libraryId }
    shown.value = {
      from: profile?.userId ?? null,
      libraryId: profile?.libraryId ?? null,
      email: profile?.email ?? '',
      outboxCount: tokenInfo?.count ?? null,
      outboxToken: tokenInfo?.token ?? null,
      partialBackup: tokenInfo?.partialBackup === true,
      retained: tokenInfo?.retained === true,
      recoveryCount: owner === null ? 0 : recoveriesOfOwner(owner).length,
      dirtyForms: hasDirtyForms(),
    }
    unsaved.value = unsavedEditors().map((editor) => ({
      editor,
      conflict: editor.risk() === 'conflict',
    }))
    checked = checkpoint()
  } finally {
    if (gen === prepareGen) checking.value = false
  }
}

let releaseSyncPause: (() => void) | null = null
watch(
  open,
  (isOpen) => {
    if (isOpen) {
      releaseSyncPause ??= account.pauseAutoSync()
      errorText.value = null
      draftTooLargeHit.value = false
      void prepare()
    } else {
      prepareGen += 1
      releaseSyncPause?.()
      releaseSyncPause = null
    }
  },
  { immediate: true },
)
onScopeDispose(() => {
  releaseSyncPause?.()
  releaseSyncPause = null
})

// Close cleanly if another tab switched or cleared the profile while the dialog was idle.
watch(
  () => account.profile,
  (next) => {
    if (!open.value || removing.value || showRetryPending.value) return
    if (next === null || (shown.value.from !== null && next.userId !== shown.value.from)) {
      open.value = false
    }
  },
)

// When a blocked delete completes asynchronously via `lateDeleted`, finish cleanly (Neon R2 B1).
watch(showRetryPending, (pending, wasPending) => {
  if (!wasPending || pending || !open.value || removing.value) return
  if (account.profile === null && !account.pendingDeletion) {
    void completeRemoval()
  } else if (account.profile !== null) {
    open.value = false
  }
})

async function handed(file: Parameters<typeof onBackupHanded>[0]) {
  const original = shown.value
  const update = await onBackupHanded(file)
  if (
    !update ||
    !open.value ||
    removing.value ||
    original !== shown.value ||
    checked !== checkpoint()
  )
    return
  if (original.outboxToken === update.previous)
    shown.value = { ...original, outboxToken: update.next }
}

async function exportEditor(editor: OpenEditor): Promise<void> {
  const attempt = prepareGen
  const exported = await editor.exportCopy().catch(() => false)
  if (attempt === prepareGen && open.value) errorText.value = exported ? null : t('export.failed')
}

function onBackupFailed(error: unknown): void {
  draftTooLargeHit.value =
    error !== null && typeof error === 'object' && 'code' in error && error.code === 'draftTooLarge'
}

async function onRetryStorage(): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  try {
    await readiness.retryStorage()
    await prepare()
  } finally {
    retrying.value = false
  }
}

async function onRetryPendingRemoval(): Promise<void> {
  if (removing.value || readiness.resuming) return
  removing.value = true
  errorText.value = null
  try {
    await account.retryPendingRemovals()
    if (!account.pendingDeletion) {
      await completeRemoval()
    } else {
      errorText.value = t('account.remove.error.blocked')
    }
  } finally {
    removing.value = false
  }
}

async function onConfirm(): Promise<void> {
  const current = shown.value
  if (
    current.from === null ||
    current.libraryId === null ||
    current.outboxCount === null ||
    current.outboxToken === null ||
    checking.value ||
    removing.value ||
    readiness.resuming ||
    confirmedSwitchRunning()
  ) {
    return
  }
  if (checkpoint() !== checked) {
    await prepare()
    errorText.value = t('account.remove.error.changed')
    return
  }
  const hold = beginConfirmedSwitch()
  if (hold === null) return
  removing.value = true
  errorText.value = null
  const owner = { userId: current.from, libraryId: current.libraryId }
  let outcome: RemoveLocalOutcome = 'not-removed'
  try {
    outcome = await account.removeLocalData(
      current.from,
      current.libraryId,
      current.outboxToken,
      current.outboxCount,
      async () => {
        if (!(await hold.stillAsShown())) return false
        if (recoveriesOfOwner(owner).length !== current.recoveryCount) return false
        if (hasDirtyForms() !== current.dirtyForms) return false
        return true
      },
    )
    if (outcome === 'removed') await nextTick()
  } catch {
    outcome = 'failed'
  } finally {
    hold.release()
    removing.value = false
  }

  switch (outcome) {
    case 'removed':
      await completeRemoval()
      return
    case 'performing':
      errorText.value = t('account.remove.error.performing')
      return
    case 'other-tabs-open':
      errorText.value = t('account.remove.error.otherTabs')
      return
    case 'locks-unavailable':
      errorText.value = t('account.remove.error.locksUnavailable')
      return
    case 'blocked':
      if (account.profile === null && !account.pendingDeletion) {
        await completeRemoval()
        return
      }
      errorText.value = t('account.remove.error.blocked')
      return
    case 'failed':
      errorText.value = t('account.remove.error.failed')
      return
    case 'ask-again':
      await prepare()
      errorText.value = t('account.remove.error.changed')
      return
    case 'unreadable':
      shown.value = { ...shown.value, outboxCount: null, outboxToken: null }
      return
    case 'not-removed':
      errorText.value = t('account.remove.error.notRemoved')
      return
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
      data-testid="remove-local-dialog"
      @escape-key-down="onDismissAttempt"
      @pointer-down-outside="onDismissAttempt"
      @interact-outside="onDismissAttempt"
    >
      <DialogHeader>
        <DialogTitle>
          {{
            showRetryPending || incompleteBackup
              ? t('account.remove.title')
              : !checking && hasUnsyncedWork
                ? t('account.remove.unsyncedHeadline')
                : t('account.remove.title')
          }}
        </DialogTitle>
        <DialogDescription class="flex flex-col gap-2">
          <span v-if="showRetryPending">{{ t('account.pendingDeletion') }}</span>
          <span v-else-if="checking" data-testid="remove-local-checking">{{
            t('switch.checking')
          }}</span>
          <span v-else-if="shown.outboxToken === null">{{ t('account.remove.unreadable') }}</span>
          <span v-else-if="incompleteBackup" role="alert" data-testid="remove-partial-backup">{{
            t('backup.partialRemove')
          }}</span>
          <span v-else-if="hasUnsyncedWork || shown.retained">{{
            t('account.remove.unsyncedBody')
          }}</span>
          <span v-else>{{ format('account.remove.cleanBody', { email: shown.email }) }}</span>
          <span v-if="!checking && shown.retained" role="alert">{{
            t('sync.retained.label')
          }}</span>
          <span
            v-for="(entry, index) in checking || incompleteBackup ? [] : unsaved"
            :key="`unsaved-${index}`"
          >
            {{
              format(
                entry.conflict ? 'account.remove.conflictChart' : 'account.remove.unsavedChart',
                {
                  title: entry.editor.title(),
                },
              )
            }}
          </span>
          <span v-if="!checking && shown.recoveryCount > 0">
            {{
              shown.recoveryCount === 1
                ? t('account.remove.recoveriesNote.one')
                : format('account.remove.recoveriesNote.other', { count: shown.recoveryCount })
            }}
          </span>
          <span v-if="!checking && shown.dirtyForms">
            {{ t('account.remove.dirtyFormsNote') }}
          </span>
        </DialogDescription>
      </DialogHeader>

      <LiveRegion
        role="alert"
        :text="errorText"
        :class="
          errorText
            ? 'rounded-lg border border-destructive/50 bg-card p-3 text-sm leading-relaxed'
            : undefined
        "
        data-testid="remove-local-error"
      />

      <ExportPanel
        v-if="
          !showRetryPending && !checking && shown.outboxToken !== null && library.session !== null
        "
        :label="t(incompleteBackup ? 'backup.partialFirst' : 'action.exportBackupFirst')"
        :prepare="prepareBackup"
        :owner-key="ownerKey"
        :error-copy="backupErrorCopy"
        :disabled="readiness.resuming"
        @failed="onBackupFailed"
        @handed="handed"
      />

      <div v-if="!checking && !incompleteBackup && unsaved.length > 0" class="flex flex-col gap-2">
        <p v-if="draftTooLargeHit" class="text-sm text-muted-foreground">
          {{ t('account.remove.exportCopyHint') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            v-for="(entry, index) in unsaved"
            :key="`export-copy-${index}`"
            variant="outline"
            :disabled="readiness.resuming"
            data-testid="remove-export-chart"
            @click="exportEditor(entry.editor)"
          >
            {{ t('action.exportCopy') }}
          </Button>
        </div>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="removing" @click="open = false">
          {{ t('action.cancel') }}
        </Button>
        <Button
          v-if="showRetryPending"
          variant="destructive"
          :disabled="removing || readiness.resuming"
          :aria-busy="removing ? 'true' : undefined"
          data-testid="remove-local-retry-pending"
          @click="onRetryPendingRemoval"
        >
          <Spinner v-if="removing" />
          {{ t('action.retryRemoval') }}
        </Button>
        <Button
          v-else-if="!checking && shown.outboxToken === null"
          :disabled="retrying"
          :aria-busy="retrying ? 'true' : undefined"
          data-testid="remove-local-retry-storage"
          @click="onRetryStorage"
        >
          {{ t('action.tryAgain') }}
        </Button>
        <Button
          v-else
          variant="destructive"
          :disabled="checking || removing || readiness.resuming || confirmedSwitchRunning()"
          :aria-busy="removing ? 'true' : undefined"
          data-testid="remove-local-confirm"
          @click="onConfirm"
        >
          <Spinner v-if="removing" />
          {{ t('action.removeLocalData') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
