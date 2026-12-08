<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import type { RemoveLocalOutcome } from '@/bootstrap/runner'
import ExportPanel from '@/components/library/ExportPanel.vue'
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
import { Spinner } from '@/components/ui/spinner'
import { format, t } from '@/copy/en'
import { readFullBackupSnapshot } from '@/db/library/live'
import { writePreference } from '@/db/library/preferences'
import {
  beginConfirmedSwitch,
  checkpoint,
  confirmedSwitchRunning,
  flushAll,
  hasDirtyForms,
  recoveriesOfOwner,
  snapshotUnresolvedDrafts,
  unsavedEditors,
  type OpenEditor,
} from '@/editor/unsaved'
import type { PreparedFile } from '@/export/download'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

/**
 * Destructive Remove Local Data confirmation dialog (C2 PLAN.md §2.5, §3, AUTH-06).
 * Uses `Dialog` (never auto-closing `AlertDialogAction`) so preflight checks, peer-exclusion
 * outcomes (`other-tabs-open`, `locks-unavailable`, `performing`), and blocked-deletion retries
 * stay visible inline without closing.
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
let backupOrigin: { readonly userId: string; readonly libraryId: string } | null = null

const ownerKey = computed(() => {
  const session = library.session
  return session === null ? null : `${session.userId}:${session.libraryId}`
})

const hasUnsyncedWork = computed(
  () =>
    (shown.value.outboxCount !== null && shown.value.outboxCount > 0) ||
    unsaved.value.length > 0 ||
    shown.value.recoveryCount > 0 ||
    shown.value.dirtyForms,
)

const showRetryPending = computed(() => account.pendingDeletion && account.profile === null)

function onDismissAttempt(event: Event): void {
  if (removing.value) event.preventDefault()
}

async function prepare(): Promise<void> {
  checking.value = true
  errorText.value = null
  draftTooLargeHit.value = false
  try {
    await flushAll()
    const profile = account.profile
    const tokenInfo = profile === null ? { count: 0, token: '' } : await account.readOutboxToken()
    const owner = profile === null ? null : { userId: profile.userId, libraryId: profile.libraryId }
    shown.value = {
      from: profile?.userId ?? null,
      libraryId: profile?.libraryId ?? null,
      email: profile?.email ?? '',
      outboxCount: tokenInfo?.count ?? null,
      outboxToken: tokenInfo?.token ?? null,
      recoveryCount: owner === null ? 0 : recoveriesOfOwner(owner).length,
      dirtyForms: hasDirtyForms(),
    }
    unsaved.value = unsavedEditors().map((editor) => ({
      editor,
      conflict: editor.risk() === 'conflict',
    }))
    checked = checkpoint()
  } finally {
    checking.value = false
  }
}

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      errorText.value = null
      draftTooLargeHit.value = false
      void prepare()
    }
  },
  { immediate: true },
)

async function prepareBackupFirst(): Promise<PreparedFile | null> {
  const access = library.access()
  const session = library.session
  if (access === null || session === null) return null
  backupOrigin = { userId: session.userId, libraryId: session.libraryId }
  const [{ exportFullBackup }, snapshot] = await Promise.all([
    import('@/backup/archive'),
    readFullBackupSnapshot(access, session),
  ])
  const result = await exportFullBackup(snapshot, {
    fallbackName: t('name.untitled'),
    appVersion: __APP_VERSION__,
    unresolvedDrafts: snapshotUnresolvedDrafts(session),
  })
  return result.file
}

function backupErrorCopy(error: unknown): string {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 'draftTooLarge'
  ) {
    draftTooLargeHit.value = true
    return t('backup.error.draftTooLarge')
  }
  return t('backup.creationFailed')
}

async function onBackupHanded(): Promise<void> {
  const access = library.access()
  const session = library.session
  if (
    access === null ||
    session === null ||
    backupOrigin === null ||
    backupOrigin.userId !== session.userId ||
    backupOrigin.libraryId !== session.libraryId
  ) {
    return
  }
  await writePreference(access, session, 'backup.lastExportedAt', Date.now())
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
  if (removing.value) return
  removing.value = true
  errorText.value = null
  try {
    await account.retryPendingRemovals()
    if (!account.pendingDeletion) {
      account.removedNotice = t('account.remove.done')
      emit('removed')
      open.value = false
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
      account.removedNotice = t('account.remove.done')
      emit('removed')
      open.value = false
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
            showRetryPending
              ? t('account.remove.title')
              : hasUnsyncedWork
                ? t('account.remove.unsyncedHeadline')
                : t('account.remove.title')
          }}
        </DialogTitle>
        <DialogDescription class="flex flex-col gap-2">
          <span v-if="showRetryPending">{{ t('account.pendingDeletion') }}</span>
          <span v-else-if="shown.outboxToken === null">{{ t('account.remove.unreadable') }}</span>
          <span v-else-if="hasUnsyncedWork">{{ t('account.remove.unsyncedBody') }}</span>
          <span v-else>{{ format('account.remove.cleanBody', { email: shown.email }) }}</span>
          <span v-if="checking" data-testid="remove-local-checking">{{
            t('switch.checking')
          }}</span>
          <span v-for="(entry, index) in checking ? [] : unsaved" :key="`unsaved-${index}`">
            {{
              format(entry.conflict ? 'switch.conflictChart' : 'switch.unsavedChart', {
                title: entry.editor.title(),
              })
            }}
          </span>
          <span v-if="!checking && shown.recoveryCount > 0">
            {{ format('account.remove.recoveriesNote', { count: shown.recoveryCount }) }}
          </span>
          <span v-if="!checking && shown.dirtyForms">
            {{ t('account.remove.dirtyFormsNote') }}
          </span>
        </DialogDescription>
      </DialogHeader>

      <Alert v-if="errorText" role="alert" data-testid="remove-local-error">
        <p class="text-sm leading-relaxed">{{ errorText }}</p>
      </Alert>

      <ExportPanel
        v-if="!showRetryPending && shown.outboxToken !== null && library.session !== null"
        :label="t('action.exportBackupFirst')"
        :prepare="prepareBackupFirst"
        :owner-key="ownerKey"
        :error-copy="backupErrorCopy"
        @handed="onBackupHanded"
      />

      <div v-if="!checking && unsaved.length > 0" class="flex flex-col gap-2">
        <p v-if="draftTooLargeHit" class="text-sm text-muted-foreground">
          {{ t('account.remove.exportCopyHint') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            v-for="(entry, index) in unsaved"
            :key="`export-copy-${index}`"
            variant="outline"
            data-testid="remove-export-chart"
            @click="entry.editor.exportCopy()"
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
          :disabled="removing"
          :aria-busy="removing ? 'true' : undefined"
          data-testid="remove-local-retry-pending"
          @click="onRetryPendingRemoval"
        >
          <Spinner v-if="removing" />
          {{ t('action.retryRemoval') }}
        </Button>
        <Button
          v-else-if="shown.outboxToken === null"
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
          :disabled="checking || removing || confirmedSwitchRunning()"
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
