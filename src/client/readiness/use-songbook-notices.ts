import { computed, type ComputedRef } from 'vue'

import type { AccountSignals, RecoveryAction } from '@/readiness/copy-map'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

/**
 * The account signals and notice actions every songbook notice shares: LibraryGate, Settings and
 * its Account section (MR F31). Switch opens the caller's own SwitchAccountDialog.
 */
export function useSongbookNotices(openSwitch: () => void): {
  readonly signals: ComputedRef<AccountSignals>
  readonly onSongbookAction: (action: RecoveryAction) => void
  readonly onStorageAction: (action: RecoveryAction) => void
} {
  const account = useAccountStore()
  const readiness = useReadinessStore()
  const signals = computed<AccountSignals>(() => ({
    session: account.session,
    bootstrap: account.bootstrap,
    mismatch: account.mismatch,
    ownerEmail: account.profile?.email ?? null,
    enrollmentPaused: account.enrollmentPaused,
    pendingDeletion: account.pendingDeletion,
  }))
  return {
    signals,
    onSongbookAction: (action) => {
      if (action === 'sign-in') void account.signIn()
      else if (action === 'switch') openSwitch()
      else if (action === 'retry-removal') void account.retryPendingRemovals()
      else void account.tryAgain()
    },
    onStorageAction: (action) => {
      if (action === 'reload') readiness.reload()
      else void readiness.retryStorage()
    },
  }
}
