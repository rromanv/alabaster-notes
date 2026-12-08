import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import type { ApplyUpdateOutcome } from '@/pwa/apply-update'
import {
  deriveLibraryGate,
  deriveReadiness,
  type DeviceDatabaseState,
  type LibraryState,
  type ShellState,
  type StorageErrorReason,
} from '@/readiness/derive'
import type { StorageEstimateResult } from '@/readiness/storage'

/** Actions the runtime provides; components only call the store. */
export interface ReadinessServices {
  retryShell(): Promise<void>
  /** Re-checks the app line without registering again (no network). */
  recheckShell(): Promise<void>
  retryStorage(): Promise<void>
  reload(): void
  applyUpdate(): Promise<ApplyUpdateOutcome>
  setPerformanceActive(active: boolean): void
}

export type RecoveryState = 'chunk-failed' | null

/** Transient readiness state (PLAN.md §4 stores/). Nothing here is persisted. */
export const useReadinessStore = defineStore('readiness', () => {
  const shell = ref<ShellState>('checking')
  const database = ref<DeviceDatabaseState>('opening')
  const library = ref<LibraryState>('unknown')
  /** The active library database's storage error (A3 PLAN.md §4.2). */
  const libraryStorage = ref<StorageErrorReason | null>(null)
  const online = ref(true)
  const recovery = ref<RecoveryState>(null)
  /** Verified newer build waiting for explicit Refresh outside performance mode (C1 PERF-08). */
  const updateReady = ref(false)
  const waitingBuildId = ref<string | null>(null)
  const performanceActive = ref(false)
  /** True from persisted `pagehide` until `pageshow` reacquires open locks & verifies ownership. */
  const resuming = ref(false)
  /** Informational only (PLAN.md §6.1): never a gate, and not shown in A1. */
  const persisted = ref<boolean | null>(null)
  const storageEstimate = ref<StorageEstimateResult | null>(null)
  let services: ReadinessServices | null = null

  const readiness = computed(() =>
    deriveReadiness({
      shell: shell.value,
      database: database.value,
      library: library.value,
      libraryStorage: libraryStorage.value,
    }),
  )
  const gate = computed(() =>
    deriveLibraryGate(database.value, library.value, libraryStorage.value),
  )

  function connect(next: ReadinessServices): void {
    services = next
  }

  async function retryShell(): Promise<void> {
    await services?.retryShell()
  }

  async function recheckShell(): Promise<void> {
    await services?.recheckShell()
  }

  async function retryStorage(): Promise<void> {
    await services?.retryStorage()
  }

  function reload(): void {
    services?.reload()
  }

  async function applyUpdate(): Promise<ApplyUpdateOutcome> {
    if (services === null) return { kind: 'unavailable' }
    return services.applyUpdate()
  }

  function setPerformanceActive(active: boolean): void {
    performanceActive.value = active
    services?.setPerformanceActive(active)
  }

  /**
   * A missing app file: show Reload, and re-check the app line rather than trust it (PLAN.md §8).
   * Reported once while the notice stands, however many imports fail.
   */
  function reportChunkFailure(): void {
    if (recovery.value === 'chunk-failed') return
    recovery.value = 'chunk-failed'
    void recheckShell()
  }

  return {
    shell,
    database,
    library,
    libraryStorage,
    online,
    recovery,
    updateReady,
    waitingBuildId,
    performanceActive,
    resuming,
    persisted,
    storageEstimate,
    readiness,
    gate,
    connect,
    retryShell,
    recheckShell,
    retryStorage,
    reload,
    applyUpdate,
    setPerformanceActive,
    reportChunkFailure,
  }
})

export type ReadinessStore = ReturnType<typeof useReadinessStore>
