<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { Mismatch } from '@/bootstrap/runner'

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
import { format, t } from '@/copy/en'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

/**
 * Confirms an account switch (A3 PLAN.md §4.6): what stays safe, and how to switch back. Focus is
 * trapped, Escape cancels, and Cancel takes initial focus. What the person sees is captured when
 * the dialog opens: the account, the songbook being left and its unsynced count, and confirming
 * switches on exactly that (PR #5 review, B2 §17 AM5, MR A1). A count that can't be read offers
 * Try Again instead of the switch.
 */
const open = defineModel<boolean>('open', { required: true })

const account = useAccountStore()
const readiness = useReadinessStore()
const library = useLibraryStore()

interface Shown {
  readonly target: Mismatch | null
  readonly from: string | null
  /** Null: the songbook being left can't be read, so its unsynced edits can't be counted. */
  readonly outbox: number | null
}
const shown = ref<Shown>({ target: null, from: null, outbox: 0 })
function capture(readable = readiness.libraryStorage === null): void {
  shown.value = {
    target: account.mismatch,
    from: account.profile?.userId ?? null,
    outbox: readable ? account.outbox : null,
  }
}
watch(
  open,
  (isOpen) => {
    if (isOpen) capture()
  },
  { immediate: true },
)

const owner = computed(() => account.profile?.email ?? '')
const current = computed(() => shown.value.target?.email ?? '')
const complete = computed(() => readiness.library === 'complete')

/** Every song's charts as ChordPro files (B2 PLAN.md §4.1): not a full backup, and it says so. */
async function exportSongs() {
  const songs = library.listSongs.map((song) => ({ id: song.id, title: song.title }))
  const [{ batchFiles }, { zipFile, batchName }] = await Promise.all([
    import('@/export/batch'),
    import('@/export/download'),
  ])
  const arrangements = await library.arrangementsOf(songs.map((song) => song.id))
  const batch = await batchFiles(songs, arrangements, 'chordpro', t('name.untitled'))
  return batch.files.length === 0 ? null : zipFile(batchName(new Date()), batch.files)
}

async function confirm(): Promise<void> {
  const { target, from, outbox } = shown.value
  const userId = target?.userId
  if (userId === undefined || outbox === null) return
  open.value = false
  // The person confirmed with the warning they saw; if it changed meanwhile, ask again (AM5).
  const outcome = await account.switchAccount(userId, outbox, from)
  if (outcome === 'ask-again' || outcome === 'unreadable') {
    capture(outcome !== 'unreadable')
    open.value = true
  }
}

async function tryAgain(): Promise<void> {
  await readiness.retryStorage()
  capture()
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent data-testid="switch-dialog">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ format('account.switch.title', { current }) }}</AlertDialogTitle>
        <AlertDialogDescription class="flex flex-col gap-2">
          <span v-if="complete">{{ format('account.switch.body', { owner }) }}</span>
          <span v-else>{{ format('account.switch.bodyIncomplete', { owner }) }}</span>
          <span v-if="shown.outbox === null">{{
            format('account.switch.unsyncedUnknown', { owner })
          }}</span>
          <span v-else-if="shown.outbox > 0">{{
            format('account.switch.unsynced', { owner })
          }}</span>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ExportPanel
        v-if="shown.outbox !== null && shown.outbox > 0 && library.session !== null"
        :label="t('export.songsFirst')"
        :prepare="exportSongs"
        :note="t('export.notBackup')"
      />
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('action.cancel') }}</AlertDialogCancel>
        <Button v-if="shown.outbox === null" @click="tryAgain">{{ t('action.tryAgain') }}</Button>
        <AlertDialogAction v-else @click="confirm">
          {{ t('account.switch.confirm') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
