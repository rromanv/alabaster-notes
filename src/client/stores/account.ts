import { defineStore } from 'pinia'
import { ref } from 'vue'

import type { BootstrapState, ProfileSummary, Session } from '@/bootstrap/runner'
import type { LibraryCounts } from '@/db/library-counts'

/** Actions the runtime provides; components only call the store. */
export interface AccountServices {
  tryAgain(): Promise<void>
  signIn(): void
  switchAccount(): Promise<void>
}

/** Transient account and enrollment state (A3 PLAN.md §4.5). Nothing here is persisted. */
export const useAccountStore = defineStore('account', () => {
  const profile = ref<ProfileSummary | null>(null)
  const session = ref<Session>('unknown')
  const bootstrap = ref<BootstrapState>('idle')
  const progress = ref<{ readonly received: number; readonly total: number } | null>(null)
  const mismatch = ref<{ readonly email: string } | null>(null)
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

  async function switchAccount(): Promise<void> {
    await services?.switchAccount()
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
