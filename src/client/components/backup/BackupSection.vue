<script setup lang="ts">
import { HardDriveDownload } from '@lucide/vue'
import { computed, ref, useTemplateRef, watch } from 'vue'

import { backupErrorCopy, useBackupExport } from '@/backup/use-backup-export'
import LiveRegion from '@/components/LiveRegion.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import { Button } from '@/components/ui/button'
import { format, formatDateTime, t } from '@/copy'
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
const restored = ref<'ordinary' | 'with-evidence' | null>(null)
const exportPanel = useTemplateRef<{ reset: () => void }>('exportPanel')

const { ownerKey, partial, prepareBackup, onBackupHanded, resetCoverage } = useBackupExport()

const lastBackupLine = computed(() => {
  const timestamp = lastExported.value.value
  if (timestamp === null) return t('backup.neverExported')
  return format('backup.lastBackup', { date: formatDateTime(timestamp) })
})

watch(
  ownerKey,
  () => {
    restored.value = null
  },
  { flush: 'sync' },
)
const restoredAnnouncement = computed(() => {
  if (!restored.value) return null
  return restored.value === 'with-evidence'
    ? `${t('backup.restored')} ${t('sync.retained.label')}`
    : t('backup.restored')
})

function onRestored(withEvidence: boolean): void {
  resetCoverage()
  exportPanel.value?.reset()
  restored.value = withEvidence ? 'with-evidence' : 'ordinary'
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
        <p v-if="partial" role="alert" data-testid="backup-partial" class="text-sm leading-relaxed">
          {{ t('backup.partialWarning') }}
        </p>
        <p v-else class="text-sm leading-relaxed text-muted-foreground">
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
          :label="t(partial ? 'backup.partialAction' : 'backup.exportAction')"
          :prepare="prepareBackup"
          :owner-key="ownerKey"
          :error-copy="backupErrorCopy"
          :note="partial ? undefined : t('backup.exportNote')"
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
                restored = null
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
