import { t } from '@/copy'

export function backupErrorCopy(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'code' in error) {
    if (error.code === 'draftTooLarge') return t('backup.error.draftTooLarge')
    if (error.code === 'duplicateTags') return t('backup.error.duplicateTags')
    if (error.code === 'duplicateTagLinks') return t('backup.error.duplicateTagLinks')
    if (error.code === 'invalidConflict') return t('backup.archived.exportError')
    if (error.code === 'invalidChart' || error.code === 'invalidText') {
      return t('backup.archived.textError')
    }
  }
  return t('backup.creationFailed')
}
