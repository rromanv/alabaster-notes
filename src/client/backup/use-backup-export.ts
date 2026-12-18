import { computed, onScopeDispose, ref, watch } from 'vue'

import { t } from '@/copy'
import { backupErrorCopy as archiveErrorCopy } from './errors'
import { readFullBackupSnapshot } from '@/db/library/live'
import { captureCut, recordBackupDate, unchanged, type ConsentCut } from '@/db/library/consent'
import { readGeneration } from '@/db/write-generation'
import { checkIdentity } from '@/db/library/writes'
import { checkpoint, snapshotDirtyForms, snapshotUnresolvedDrafts } from '@/editor/unsaved'
import type { PreparedFile } from '@/export/download'
import { ExportChanged } from '@/export/verification'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

class UnsupportedCoverage extends Error {}

export function backupErrorCopy(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null
  if (code === 'draftTooLarge') return t('backup.error.draftTooLarge')
  if (
    error instanceof UnsupportedCoverage ||
    code === 'tooLarge' ||
    code === 'tooManyEntries' ||
    code === 'invalidManifest' ||
    code === 'invalidChart'
  )
    return t('backup.error.fullUnavailable')
  return archiveErrorCopy(error)
}

/** Keep coverage bound to the prepared file, even if isolation clears before Save or Share. */
export function useBackupExport() {
  const library = useLibraryStore()
  const readiness = useReadinessStore()
  const ownerKey = computed(() => {
    const session = library.session
    return session === null ? null : `${session.userId}:${session.libraryId}`
  })
  let generation = 0
  let completeFile: { blob: Blob; cut: ConsentCut; valid: () => boolean } | null = null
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
  onScopeDispose(resetCoverage)

  async function prepareBackup(): Promise<PreparedFile | null> {
    const session = library.session
    const access = library.access()
    if (readiness.resuming || !session || !access) return null
    const current = ++generation
    completeFile = null
    const registry = access.registry()
    const handle = access.library()
    const drafts = checkpoint()
    const db = await checkIdentity(access, session)
    const stamp = await readGeneration(db)
    if (!stamp) throw new Error('Unverified export')
    const valid = () =>
      generation === current &&
      session === library.session &&
      access === library.access() &&
      access.registry() === registry &&
      access.library() === handle &&
      handle?.db === db &&
      !readiness.resuming &&
      drafts === checkpoint()
    const [{ exportFullBackup }, snapshot] = await Promise.all([
      import('@/backup/archive'),
      readFullBackupSnapshot(access, session),
    ])
    if (!valid()) throw new ExportChanged()
    const forms = snapshot.recovery
      ? await snapshotDirtyForms({ access, session }, snapshot.recovery.owner)
      : []
    if (!forms || (snapshot.fresh && !snapshot.recovery)) throw new UnsupportedCoverage()
    if (!valid()) throw new ExportChanged()
    preparedPartial.value = snapshot.partial
    const { file } = await exportFullBackup(snapshot, {
      fallbackName: t('name.untitled'),
      appVersion: __APP_VERSION__,
      unresolvedDrafts: snapshotUnresolvedDrafts(session),
      forms,
      draftSuffix: t('backup.draftSuffix'),
    })
    if (!valid()) throw new ExportChanged()
    if (file.partialBackup) preparedPartial.value = true
    const cut = await captureCut(db, session, stamp)
    if (!cut || !valid()) throw new ExportChanged()
    if (!preparedPartial.value) completeFile = { blob: file.blob, cut, valid }
    return {
      ...file,
      verify: async () => {
        if (!valid() || (await checkIdentity(access, session)) !== db) return false
        return (await unchanged(db, session, cut)) && valid()
      },
    }
  }

  async function onBackupHanded(
    file: PreparedFile,
  ): Promise<{ previous: string; next: string } | null> {
    const session = library.session
    const access = library.access()
    const handoff = completeFile
    if (
      !session ||
      !access ||
      partial.value ||
      !handoff ||
      handoff.blob !== file.blob ||
      !handoff.valid()
    )
      return null
    completeFile = null
    const after = await recordBackupDate(
      access,
      session,
      handoff.cut,
      handoff.valid,
      Date.now(),
    ).catch(() => null)
    return after ? { previous: handoff.cut.token, next: after.token } : null
  }

  return { ownerKey, partial, prepareBackup, onBackupHanded, resetCoverage }
}
