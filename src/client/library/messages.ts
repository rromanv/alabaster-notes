import { t, type CopyKey } from '@/copy/en'
import type { WriteFailure } from '@/db/library/writes'

/**
 * The line shown when a write doesn't happen (B2 PLAN.md §10). Nothing is ever called saved, and
 * no line promises an action the screen doesn't offer: the form has Try Again, Export a Copy and
 * Load Latest; the song screen and list don't, so their storage line asks only for space.
 */
export function failureKey(kind: WriteFailure, where: 'form' | 'screen' = 'screen'): CopyKey {
  switch (kind) {
    case 'changed':
      return where === 'form' ? 'form.changed' : 'song.changedElsewhere'
    case 'storage-full':
      return where === 'form' ? 'form.storageFull' : 'song.storageFull'
    case 'invalid':
    case 'stale':
    case 'failed':
      return where === 'form' ? 'save.failed' : 'song.actionFailed'
  }
}

/** A language as a musician reads it: English, Spanish, or the code as written (§3.2). */
export function languageName(code: string): string {
  switch (code.toLowerCase()) {
    case 'en':
      return t('form.languageEnglish')
    case 'es':
      return t('form.languageSpanish')
    default:
      return code
  }
}
