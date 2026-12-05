<script setup lang="ts">
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui'
import { computed, ref, watch } from 'vue'

import type { Mismatch } from '@/bootstrap/runner'

import ExportPanel from '@/components/library/ExportPanel.vue'
import { buttonVariants } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

/**
 * Confirms an account switch (A3 PLAN.md §4.6): what stays safe, and how to switch back. Focus is
 * trapped, Escape cancels, and Cancel takes initial focus. The account is captured when the dialog
 * opens, and confirming switches to that account only (PR #5 review).
 */
const open = defineModel<boolean>('open', { required: true })

const account = useAccountStore()
const readiness = useReadinessStore()
const library = useLibraryStore()

const target = ref<Mismatch | null>(null)
watch(
  open,
  (isOpen) => {
    if (isOpen) target.value = account.mismatch
  },
  { immediate: true },
)

const owner = computed(() => account.profile?.email ?? '')
const current = computed(() => target.value?.email ?? '')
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
  open.value = false
  const userId = target.value?.userId
  if (userId === undefined) return
  // The person confirmed with the warning they saw; if it changed meanwhile, ask again (AM5).
  const outcome = await account.switchAccount(userId, account.outbox)
  if (outcome === 'ask-again') open.value = true
}
</script>

<template>
  <AlertDialogRoot v-model:open="open">
    <AlertDialogPortal>
      <AlertDialogOverlay class="fixed inset-0 z-40 bg-black/50" />
      <AlertDialogContent
        data-testid="switch-dialog"
        class="fixed top-1/2 left-1/2 z-50 grid w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border bg-background p-6 shadow-lg"
      >
        <AlertDialogTitle class="text-lg font-semibold">
          {{ format('account.switch.title', { current }) }}
        </AlertDialogTitle>
        <AlertDialogDescription class="flex flex-col gap-2 text-muted-foreground">
          <span v-if="complete">{{ format('account.switch.body', { owner }) }}</span>
          <span v-else>{{ format('account.switch.bodyIncomplete', { owner }) }}</span>
          <span v-if="account.outbox > 0">{{ format('account.switch.unsynced', { owner }) }}</span>
        </AlertDialogDescription>
        <ExportPanel
          v-if="account.outbox > 0 && library.session !== null"
          :label="t('export.songsFirst')"
          :prepare="exportSongs"
          :note="t('export.notBackup')"
        />
        <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel :class="buttonVariants({ variant: 'outline' })">
            {{ t('action.cancel') }}
          </AlertDialogCancel>
          <AlertDialogAction :class="buttonVariants()" @click="confirm">
            {{ t('account.switch.confirm') }}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
