import type { CopyKey } from '@/copy/en'
import type { WriteFailure } from '@/db/library/writes'

/** The line shown when a write doesn't happen (B2 PLAN.md §10). Nothing is ever called saved. */
export function failureKey(kind: WriteFailure): CopyKey {
  switch (kind) {
    case 'changed':
      return 'form.changed'
    case 'storage-full':
      return 'form.storageFull'
    case 'invalid':
    case 'stale':
    case 'failed':
      return 'save.failed'
  }
}
