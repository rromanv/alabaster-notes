<script setup lang="ts">
import { HardDriveDownload } from '@lucide/vue'
import { computed, ref, useTemplateRef } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import { Button } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import { readFullBackupSnapshot } from '@/db/library/live'
import { writePreference } from '@/db/library/preferences'
import { snapshotUnresolvedDrafts } from '@/editor/unsaved'
import type { PreparedFile } from '@/export/download'
import { usePreference } from '@/library/use-preference'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import BackupRestoreDialog from './BackupRestoreDialog.vue'

/**
 * Settings → Backup & Restore (C2 PLAN.md §3, BAK-01, BAK-02, BAK-05).
 * Works completely offline, keeps JSZip strictly lazy behind dynamic import, and records
 * `backup.lastExportedAt` only after actual browser handoff (Save or completed Share).
 */
const library = useLibraryStore()
const readiness = useReadinessStore()
const lastExported = usePreference('backup.lastExportedAt')
const restoring = ref(false)
const restoredAnnouncement = ref<string | null>(null)
const exportPanel = useTemplateRef<{ reset: () => void }>('exportPanel')

const ownerKey = computed(() => {
  const session = library.session
  return session === null ? null : `${session.userId}:${session.libraryId}`
})

const lastBackupLine = computed(() => {
  const timestamp = lastExported.value.value
  if (timestamp === null) return t('backup.neverExported')
  const formatted = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp))
  return format('backup.lastBackup', { date: formatted })
})

let preparedSession: { readonly userId: string; readonly libraryId: string } | null = null

async function prepareFullBackup(): Promise<PreparedFile | null> {
  if (readiness.resuming) return null
  const access = library.access()
  const session = library.session
  if (access === null || session === null) return null
  preparedSession = { userId: session.userId, libraryId: session.libraryId }
  const [{ exportFullBackup }, snapshot] = await Promise.all([
    import('@/backup/archive'),
    readFullBackupSnapshot(access, session),
  ])
  const unresolvedDrafts = snapshotUnresolvedDrafts(session)
  const result = await exportFullBackup(snapshot, {
    fallbackName: t('name.untitled'),
    appVersion: __APP_VERSION__,
    unresolvedDrafts,
    draftSuffix: t('backup.draftSuffix'),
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
    return t('backup.error.draftTooLarge')
  }
  return t('backup.creationFailed')
}

async function onBackupHanded(): Promise<void> {
  if (readiness.resuming) return
  const access = library.access()
  const session = library.session
  if (
    access === null ||
    session === null ||
    preparedSession === null ||
    preparedSession.userId !== session.userId ||
    preparedSession.libraryId !== session.libraryId
  ) {
    return
  }
  await writePreference(access, session, 'backup.lastExportedAt', Date.now())
}

function onRestored(): void {
  exportPanel.value?.reset()
  restoredAnnouncement.value = t('backup.restored')
}
</script>

<template>
  <section
    v-if="library.session !== null"
    aria-labelledby="backup-heading"
    :inert="readiness.resuming"
    class="flex flex-col gap-2"
    data-testid="backup-section"
  >
    <h2 id="backup-heading" tabindex="-1" class="flex items-center gap-2 text-sm font-semibold">
      <HardDriveDownload class="size-4 text-muted-foreground" aria-hidden="true" />
      <span>{{ t('backup.heading') }}</span>
    </h2>
    <div class="divide-y divide-border rounded-xl border bg-card">
      <div class="flex flex-col gap-1 p-4">
        <p class="text-sm font-medium">{{ t('backup.reminder.headline') }}</p>
        <p class="text-sm leading-relaxed text-muted-foreground">
          {{ t('backup.reminder.body') }}
        </p>
        <p
          class="pt-1 text-xs text-muted-foreground tabular-nums"
          data-testid="backup-last-exported"
        >
          {{ lastBackupLine }}
        </p>
      </div>
      <div class="flex flex-col gap-3 p-4">
        <ExportPanel
          ref="exportPanel"
          :label="t('backup.exportAction')"
          :prepare="prepareFullBackup"
          :owner-key="ownerKey"
          :error-copy="backupErrorCopy"
          :note="t('backup.exportNote')"
          :disabled="readiness.resuming"
          @handed="onBackupHanded"
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            :disabled="readiness.resuming"
            data-testid="backup-restore-open"
            @click="
              () => {
                if (readiness.resuming) return
                restoredAnnouncement = null
                restoring = true
              }
            "
          >
            {{ t('backup.restoreAction') }}
          </Button>
        </div>
        <LiveRegion :text="restoredAnnouncement" data-testid="backup-restored-status" />
      </div>
    </div>
    <BackupRestoreDialog v-model:open="restoring" @restored="onRestored" />
  </section>
</template>
