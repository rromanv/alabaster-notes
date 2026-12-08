import { defineStore } from 'pinia'
import { ref } from 'vue'

import type {
  BootstrapState,
  Mismatch,
  ProfileSummary,
  RemoveLocalOutcome,
  Session,
  SwitchOutcome,
} from '@/bootstrap/runner'
import type { LibraryCounts } from '@/db/library-counts'
import type { OutboxToken } from '@/db/library/live'

/** Actions the runtime provides; components only call the store. */
export interface AccountServices {
  tryAgain(): Promise<void>
  signIn(): Promise<void> | void
  /** Online-only Cloudflare Access logout; leaves local IndexedDB data untouched (AUTH-06). */
  signOut(): void
  /**
   * Switches to this signed-in user only if that is still who is signed in, the account and
   * songbook that were open (`shownFrom`, `shownLibrary`) still are, and the unsynced count the
   * person saw (`shownOutbox`) is still right (B2 PLAN.md §17 AM5, MR A1), as are the open charts
   * the warning showed (`stillAsShown`, B3 Sol R7).
   */
  switchAccount(
    targetUserId: string,
    shownOutbox: number,
    shownFrom: string | null,
    shownLibrary: string | null,
    stillAsShown: () => Promise<boolean>,
  ): Promise<SwitchOutcome>
  /** Destructive local device removal guarded by Web Locks and outbox-token verification. */
  removeLocalData(
    shownFrom: string,
    shownLibrary: string,
    shownOutboxToken: string,
    shownOutboxCount: number,
    stillAsShown: () => Promise<boolean>,
  ): Promise<RemoveLocalOutcome>
  readOutboxToken(): Promise<OutboxToken | null>
  retryPendingRemovals(): Promise<void>
}

/** Transient account and enrollment state (A3 PLAN.md §4.5, C2 AUTH-06). Nothing here is persisted. */
export const useAccountStore = defineStore('account', () => {
  const profile = ref<ProfileSummary | null>(null)
  const session = ref<Session>('unknown')
  const bootstrap = ref<BootstrapState>('idle')
  const progress = ref<{ readonly received: number; readonly total: number } | null>(null)
  const mismatch = ref<Mismatch | null>(null)
  const counts = ref<LibraryCounts | null>(null)
  const outbox = ref(0)
  const enrollmentPaused = ref(false)
  const pendingDeletion = ref(false)
  /** Post-removal status text persisted across `AppShell`'s `songbookKey` remount (C2 AUTH-06). */
  const removedNotice = ref<string | null>(null)
  /** Open state for `RemoveLocalDataDialog`, hosted in `AppShell` outside `:key="songbookKey"`. */
  const removeDialogOpen = ref(false)
  let services: AccountServices | null = null

  function connect(next: AccountServices): void {
    services = next
  }

  async function tryAgain(): Promise<void> {
    await services?.tryAgain()
  }

  async function signIn(): Promise<void> {
    await services?.signIn()
  }

  function signOut(): void {
    services?.signOut()
  }

  async function switchAccount(
    targetUserId: string,
    shownOutbox: number,
    shownFrom: string | null,
    shownLibrary: string | null,
    stillAsShown: () => Promise<boolean>,
  ): Promise<SwitchOutcome> {
    return (
      (await services?.switchAccount(
        targetUserId,
        shownOutbox,
        shownFrom,
        shownLibrary,
        stillAsShown,
      )) ?? 'not-switched'
    )
  }

  async function removeLocalData(
    shownFrom: string,
    shownLibrary: string,
    shownOutboxToken: string,
    shownOutboxCount: number,
    stillAsShown: () => Promise<boolean>,
  ): Promise<RemoveLocalOutcome> {
    return (
      (await services?.removeLocalData(
        shownFrom,
        shownLibrary,
        shownOutboxToken,
        shownOutboxCount,
        stillAsShown,
      )) ?? 'not-removed'
    )
  }

  async function readOutboxToken(): Promise<OutboxToken | null> {
    return (await services?.readOutboxToken()) ?? null
  }

  async function retryPendingRemovals(): Promise<void> {
    await services?.retryPendingRemovals()
  }

  return {
    profile,
    session,
    bootstrap,
    progress,
    mismatch,
    counts,
    outbox,
    enrollmentPaused,
    pendingDeletion,
    removedNotice,
    removeDialogOpen,
    connect,
    tryAgain,
    signIn,
    signOut,
    switchAccount,
    removeLocalData,
    readOutboxToken,
    retryPendingRemovals,
  }
})

export type AccountStore = ReturnType<typeof useAccountStore>
