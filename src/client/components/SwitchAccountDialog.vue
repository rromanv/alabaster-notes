<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, useTemplateRef, watch } from 'vue'

import type { Mismatch, SwitchOutcome } from '@/bootstrap/runner'
import { backupErrorCopy, useBackupExport } from '@/backup/use-backup-export'

import LiveRegion from '@/components/LiveRegion.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { format, t } from '@/copy'
import { readConsent, readSongExport } from '@/db/library/live'
import { sameOwner } from '@/db/library/ownership'
import {
  beginConfirmedSwitch,
  confirmedSwitchRunning,
  flushAll,
  checkpoint,
  unsavedEditors,
  type OpenEditor,
} from '@/editor/unsaved'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

/**
 * Confirms an account switch (A3 PLAN.md §4.6): what stays safe, and how to switch back. Focus is
 * trapped, Escape cancels, and Cancel takes initial focus. What the person sees is captured when
 * the dialog opens: the account, the songbook being left and its unsynced count, and confirming
 * switches on exactly that (PR #5 review, B2 §17 AM5, MR A1). A count that can't be read offers
 * Try Again instead of the switch, and nothing else: a songbook that is reconnecting or reported
 * a storage error has no count yet, and only a fresh count or a confirmed absence clears that.
 *
 * Open chart editors are saved first, and the count is read again after that save (B3 PLAN.md
 * §9.5, §18 AM2); a chart that still couldn't be saved is named, with Export a Copy. From Switch
 * until the outcome, editors are read-only, so nothing typed meanwhile is lost unseen.
 */
const open = defineModel<boolean>('open', { required: true })

const account = useAccountStore()
const readiness = useReadinessStore()
const library = useLibraryStore()
const { partial, prepareBackup, onBackupHanded, resetCoverage } = useBackupExport()

interface Shown {
  readonly target: Mismatch | null
  readonly from: string | null
  readonly library: string | null
  /** Null: the songbook being left can't be read, so its unsynced edits can't be counted. */
  readonly outbox: number | null
  readonly token: string
}
const shown = ref<Shown>({ target: null, from: null, library: null, outbox: 0, token: '' })

/** The runner's count is current only once it has read the songbook or found it absent. */
function countIsCurrent(): boolean {
  if (account.profile === null) return true
  if (readiness.library === 'incomplete' && account.isolatedWork) return false
  return readiness.libraryStorage === null && readiness.library !== 'unknown'
}
function capture(readable = countIsCurrent(), count: number = account.outbox, token = ''): void {
  shown.value = {
    target: account.mismatch,
    from: account.profile?.userId ?? null,
    library: account.profile?.libraryId ?? null,
    outbox: readable ? count : null,
    token,
  }
}

/**
 * Open editors whose text couldn't be saved, and why, as the dialog last checked them: the line
 * stays what was checked until the next check (Opus R7).
 */
const unsaved = ref<{ readonly editor: OpenEditor; readonly conflict: boolean }[]>([])
const checking = ref(false)
const copyFailed = ref(false)
let checked = ''
let preparation = 0

/** Saves every open editor, then counts unsynced edits from storage, not the live count. */
async function prepare(): Promise<void> {
  const attempt = ++preparation
  const owner = account.profile
  const target = account.mismatch
  checking.value = true
  try {
    await flushAll()
    if (attempt !== preparation || !open.value) return
    const editors = checkpoint()
    const db = library.access()?.library()?.db ?? null
    if (db !== null && countIsCurrent()) {
      const consent = owner === null ? null : await readConsent(db, owner).catch(() => null)
      if (attempt !== preparation) return
      capture(
        consent !== null &&
          owner !== null &&
          countIsCurrent() &&
          account.mismatch === target &&
          editors === checkpoint() &&
          sameOwner(account.profile, owner) &&
          library.access()?.library()?.db === db,
        consent?.owned ?? 0,
        consent?.cut.token,
      )
    } else {
      capture()
    }
    unsaved.value = unsavedEditors().map((editor) => ({
      editor,
      conflict: editor.risk() === 'conflict',
    }))
    checked = editors
  } catch {
    if (attempt === preparation) capture(false)
  } finally {
    if (attempt === preparation) checking.value = false
  }
}
/** Set when the dialog reopens with an outcome it already captured, so opening keeps it. */
let keepShown = false
let releaseSyncPause: (() => void) | null = null
watch(
  open,
  (isOpen) => {
    copyFailed.value = false
    if (isOpen) {
      releaseSyncPause ??= account.pauseAutoSync()
      if (!keepShown) {
        capture()
        // What this opening checks, and nothing left from an earlier one (Neon R1).
        unsaved.value = []
        checked = checkpoint()
        void prepare()
      }
    } else {
      resetCoverage()
      preparation++
      checking.value = false
      releaseSyncPause?.()
      releaseSyncPause = null
    }
    keepShown = false
  },
  { immediate: true },
)
onScopeDispose(() => {
  preparation++
  releaseSyncPause?.()
  releaseSyncPause = null
})

const owner = computed(() => account.profile?.email ?? '')
const current = computed(() => shown.value.target?.email ?? '')
const complete = computed(() => readiness.library === 'complete')
const exportOwner = computed(() => {
  const session = library.session
  if (
    session === null ||
    !sameOwner(account.profile, session) ||
    session.userId !== shown.value.from ||
    session.libraryId !== shown.value.library
  )
    return null
  return `${session.userId}:${session.libraryId}`
})

/** Every song's charts as ChordPro files (B2 PLAN.md §4.1): not a full backup, and it says so. */
async function exportSongs() {
  const origin = exportOwner.value
  const deps = library.writeDeps()
  if (origin === null || !deps) throw new Error('Export unavailable')
  const [{ batchFiles, batchZipFiles }, { zipFile, batchName }] = await Promise.all([
    import('@/export/batch'),
    import('@/export/download'),
  ])
  if (origin !== exportOwner.value) return null
  const { songs, arrangements, verify } = await readSongExport(deps.access, deps.session)
  if (origin !== exportOwner.value) return null
  const batch = await batchFiles(songs, arrangements, 'chordpro', t('name.untitled'))
  if (batch.files.length === 0 || origin !== exportOwner.value) return null
  const file = await zipFile(batchName(new Date()), batchZipFiles(batch))
  if (origin !== exportOwner.value || library.session !== deps.session)
    throw new Error('Export unavailable')
  return {
    ...file,
    verify: async () =>
      (await verify()) &&
      open.value &&
      origin === exportOwner.value &&
      library.session === deps.session,
  }
}

async function handed(file: Parameters<typeof onBackupHanded>[0]) {
  const original = shown.value
  const update = await onBackupHanded(file)
  if (
    update &&
    open.value &&
    original === shown.value &&
    checked === checkpoint() &&
    original.token === update.previous
  )
    shown.value = { ...original, token: update.next }
}

async function exportEditorCopy(editor: OpenEditor): Promise<void> {
  const origin = exportOwner.value
  copyFailed.value = false
  const result = origin !== null && (await editor.exportCopy().catch(() => false))
  if (open.value && origin === exportOwner.value && !result) copyFailed.value = true
}

async function confirm(): Promise<void> {
  const { target, from, library: outgoing, outbox, token } = shown.value
  const userId = target?.userId
  if (
    userId === undefined ||
    outbox === null ||
    checking.value ||
    readiness.resuming ||
    confirmedSwitchRunning()
  ) {
    return
  }
  // A chart that changed after the check: check again rather than switch on an old warning.
  if (checkpoint() !== checked) {
    keepShown = true
    open.value = true
    await nextTick()
    keepShown = false
    await prepare()
    return
  }
  // One switch at a time, from any dialog (Sol R8): a second would cancel the first, whose end
  // would then unlock the editors while the second still ran.
  const hold = beginConfirmedSwitch()
  if (hold === null) return
  open.value = false
  let outcome: SwitchOutcome = 'not-switched'
  try {
    // The person confirmed with the warning they saw; if it changed meanwhile, ask again (AM5).
    outcome = await account.switchAccount(
      userId,
      outbox,
      from,
      outgoing,
      () => hold.stillAsShown(),
      token,
    )
    // After a switch, every editor has been replaced by the next render; only then is it let go.
    if (outcome === 'switched') await nextTick()
  } catch {
    // A switch that failed to run didn't happen: the notice still offers it (Opus, Neon R9).
    outcome = 'not-switched'
  } finally {
    // Whatever happened, the charts and every Switch are free again.
    hold.release()
  }
  if (outcome === 'ask-again' || outcome === 'unreadable') {
    // The runner just counted (or failed to): show that, not a count from before.
    capture(outcome === 'ask-again')
    keepShown = true
    open.value = true
    // The open watcher has run by the next tick; the flag never outlives this reopen.
    await nextTick()
    keepShown = false
    // An open chart may be why it asks again (Sol R7): name what's at risk now.
    if (outcome === 'ask-again') await prepare()
  }
}

const retrying = ref(false)
const switchAction = useTemplateRef<{ $el: HTMLElement }>('switchAction')
const retryButton = useTemplateRef<{ $el: HTMLElement }>('retryButton')

/**
 * Storage Try Again, once at a time. When it recovers, the Switch it revealed takes focus, but only
 * if Try Again still had it: someone who moved on to Cancel stays there.
 */
async function tryAgain(): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  const hadFocus = () => document.activeElement === retryButton.value?.$el
  let keepFocus = false
  try {
    await readiness.retryStorage()
    keepFocus = hadFocus()
    // Open charts are saved and named again once the songbook can be read.
    await prepare()
  } finally {
    retrying.value = false
  }
  if (shown.value.outbox === null || !keepFocus || !open.value) return
  await nextTick()
  switchAction.value?.$el.focus()
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent data-testid="switch-dialog">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ format('account.switch.title', { current }) }}</AlertDialogTitle>
        <AlertDialogDescription class="flex flex-col gap-2">
          <span v-if="shown.outbox === null">{{
            format('account.switch.unsyncedUnknown', { owner })
          }}</span>
          <template v-else>
            <span v-if="complete">{{ format('account.switch.body', { owner }) }}</span>
            <span v-else>{{ format('account.switch.bodyIncomplete', { owner }) }}</span>
          </template>
          <span v-if="shown.outbox !== null && shown.outbox > 0">{{
            format('account.switch.unsynced', { owner })
          }}</span>
          <span v-if="checking" data-testid="switch-checking">{{ t('switch.checking') }}</span>
          <span v-for="(entry, index) in checking ? [] : unsaved" :key="`unsaved-${index}`">{{
            format(entry.conflict ? 'switch.conflictChart' : 'switch.unsavedChart', {
              title: entry.editor.title(),
            })
          }}</span>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ExportPanel
        v-if="!checking && shown.outbox !== null && shown.outbox > 0 && exportOwner !== null"
        :owner-key="exportOwner"
        :label="t('export.songsFirst')"
        :prepare="exportSongs"
        :note="t('export.notBackup')"
        :disabled="readiness.resuming"
      />
      <div
        v-if="!checking && shown.outbox !== null && complete && exportOwner !== null"
        data-testid="switch-backup"
      >
        <p v-if="partial" role="alert" class="text-sm leading-relaxed">
          {{ t('backup.partialWarning') }}
        </p>
        <ExportPanel
          :owner-key="exportOwner"
          :label="t(partial ? 'backup.partialFirst' : 'account.switch.backupOptional')"
          :prepare="prepareBackup"
          :error-copy="backupErrorCopy"
          :disabled="readiness.resuming"
          @handed="handed"
        />
      </div>
      <div v-if="!checking && unsaved.length > 0" class="flex flex-wrap gap-2">
        <Button
          v-for="(entry, index) in unsaved"
          :key="`export-${index}`"
          variant="outline"
          :disabled="readiness.resuming"
          data-testid="switch-export-chart"
          @click="exportEditorCopy(entry.editor)"
        >
          {{ t('action.exportCopy') }}
        </Button>
      </div>
      <LiveRegion role="alert" :text="copyFailed ? t('export.failed') : null" />
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('action.cancel') }}</AlertDialogCancel>
        <Button
          v-if="shown.outbox === null"
          ref="retryButton"
          :aria-disabled="retrying ? 'true' : undefined"
          :aria-busy="retrying ? 'true' : undefined"
          @click="tryAgain"
          >{{ t('action.tryAgain') }}</Button
        >
        <AlertDialogAction
          v-else
          ref="switchAction"
          :disabled="checking || readiness.resuming || confirmedSwitchRunning()"
          data-testid="switch-confirm"
          @click="confirm"
        >
          {{ t('account.switch.confirm') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
