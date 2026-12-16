import { computed, ref, watch } from 'vue'

import { t } from '@/copy'
import { readFullBackupSnapshot } from '@/db/library/live'
import { writePreference } from '@/db/library/preferences'
import { snapshotUnresolvedDrafts } from '@/editor/unsaved'
import type { PreparedFile } from '@/export/download'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

/** Keep coverage bound to the prepared file, even if isolation clears before Save or Share. */
export function useBackupExport() {
  const library = useLibraryStore()
  const readiness = useReadinessStore()
  const ownerKey = computed(() => {
    const session = library.session
    return session === null ? null : `${session.userId}:${session.libraryId}`
  })
  let generation = 0
  let completeFile: Blob | null = null
  const preparedPartial = ref(false)
  const partial = computed(
    () => preparedPartial.value || library.syncSummary?.partialBackup === true,
  )

  function resetCoverage(): void {
    generation++
    completeFile = null
    preparedPartial.value = false
  }
  watch(ownerKey, resetCoverage, { flush: 'sync' })

  async function prepareBackup(): Promise<PreparedFile | null> {
    const session = library.session
    const access = library.access()
    if (readiness.resuming || !session || !access) return null
    const current = ++generation
    completeFile = null
    const [{ exportFullBackup }, snapshot] = await Promise.all([
      import('@/backup/archive'),
      readFullBackupSnapshot(access, session),
    ])
    if (generation !== current || session !== library.session) return null
    preparedPartial.value = snapshot.partial
    const { file } = await exportFullBackup(snapshot, {
      fallbackName: t('name.untitled'),
      appVersion: __APP_VERSION__,
      unresolvedDrafts: snapshotUnresolvedDrafts(session),
      draftSuffix: t('backup.draftSuffix'),
    })
    if (generation !== current || session !== library.session) return null
    if (file.partialBackup) preparedPartial.value = true
    if (!preparedPartial.value) completeFile = file.blob
    return file
  }

  async function onBackupHanded(file: PreparedFile): Promise<void> {
    const session = library.session
    const access = library.access()
    if (readiness.resuming || !session || !access || partial.value || completeFile !== file.blob)
      return
    await writePreference(access, session, 'backup.lastExportedAt', Date.now())
  }

  return { ownerKey, partial, prepareBackup, onBackupHanded, resetCoverage }
}
