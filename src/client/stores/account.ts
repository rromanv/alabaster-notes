import { defineStore } from 'pinia'
import { ref } from 'vue'

import type {
  BootstrapState,
  Mismatch,
  ProfileSummary,
  Session,
  SwitchOutcome,
} from '@/bootstrap/runner'
import type { LibraryCounts } from '@/db/library-counts'

/** Actions the runtime provides; components only call the store. */
export interface AccountServices {
  tryAgain(): Promise<void>
  signIn(): void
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
    stillAsShown?: () => Promise<boolean>,
  ): Promise<SwitchOutcome>
}

/** Transient account and enrollment state (A3 PLAN.md §4.5). Nothing here is persisted. */
export const useAccountStore = defineStore('account', () => {
  const profile = ref<ProfileSummary | null>(null)
  const session = ref<Session>('unknown')
  const bootstrap = ref<BootstrapState>('idle')
  const progress = ref<{ readonly received: number; readonly total: number } | null>(null)
  const mismatch = ref<Mismatch | null>(null)
  const counts = ref<LibraryCounts | null>(null)
  const outbox = ref(0)
  let services: AccountServices | null = null

  function connect(next: AccountServices): void {
    services = next
  }

  async function tryAgain(): Promise<void> {
    await services?.tryAgain()
  }

  function signIn(): void {
    services?.signIn()
  }

  async function switchAccount(
    targetUserId: string,
    shownOutbox: number,
    shownFrom: string | null,
    shownLibrary: string | null,
    stillAsShown?: () => Promise<boolean>,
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

  return {
    profile,
    session,
    bootstrap,
    progress,
    mismatch,
    counts,
    outbox,
    connect,
    tryAgain,
    signIn,
    switchAccount,
  }
})

export type AccountStore = ReturnType<typeof useAccountStore>
