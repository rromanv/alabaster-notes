import { browserHttp } from '@/api/http'
import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { deviceLabel } from '@/bootstrap/device-label'
import { createDeviceRegistry } from '@/db/device-db'
import type { LibraryAccess, LockRequester } from '@/db/library/access'
import type { IndexedDbDeps } from '@/db/factory'
import type { DatabaseState, ManagedDatabase } from '@/db/open'
import { bindPageLifecycle } from '@/db/page-lifecycle'
import { setPageSuspended } from '@/editor/unsaved'
import { reloadApp } from '@/lib/reload'
import { applyWaitingUpdate } from '@/pwa/apply-update'
import { parseCheckPerforming, performingStatusMessage } from '@/pwa/protocol'
import { registerServiceWorker } from '@/pwa/register'
import { resetSongListOrigin } from '@/router'
import type { AccountStore } from '@/stores/account'
import type { ReadinessStore } from '@/stores/readiness'

import type { DeviceDatabaseState } from './derive'
import { ShellTracker } from './shell'
import { estimateStorage, requestPersistence } from './storage'

export interface ReadinessRuntime {
  readonly registry: ManagedDatabase
  readonly shell: ShellTracker
  readonly account: AccountRuntime
  /** How library screens reach storage (B2 PLAN.md §4.1). */
  readonly libraryAccess: LibraryAccess
  stop(): void
}

export interface ReadinessEnvironment {
  /** Only a separately selected, verified empty origin may use this build path. */
  readonly freshReplica?: boolean
  readonly window: Window
  readonly deps: IndexedDbDeps
  /** False in dev builds, where no worker is built (shell reads `unsupported`). */
  readonly serviceWorkerEnabled: boolean
  readonly buildId: string
  /** True when the page initially loaded onto a `/perform/*` route (C1 PERF-08). */
  readonly initialPerformance?: boolean
}

function asDeviceState(state: DatabaseState): DeviceDatabaseState {
  // create-or-open never reports `absent`; treat it as unavailable defensively.
  return state === 'absent' ? 'unavailable' : state
}

/** One object over both stores, so the runner writes account and library signals in one place. */
function accountState(readiness: ReadinessStore, account: AccountStore): AccountState {
  return {
    get profile() {
      return account.profile
    },
    set profile(value) {
      account.profile = value
    },
    get session() {
      return account.session
    },
    set session(value) {
      account.session = value
    },
    get bootstrap() {
      return account.bootstrap
    },
    set bootstrap(value) {
      account.bootstrap = value
    },
    get progress() {
      return account.progress
    },
    set progress(value) {
      account.progress = value
    },
    get mismatch() {
      return account.mismatch
    },
    set mismatch(value) {
      account.mismatch = value
    },
    get counts() {
      return account.counts
    },
    set counts(value) {
      account.counts = value
    },
    get outbox() {
      return account.outbox
    },
    set outbox(value) {
      account.outbox = value
    },
    get enrollmentPaused() {
      return account.enrollmentPaused
    },
    set enrollmentPaused(value) {
      account.enrollmentPaused = value
    },
    get pendingDeletion() {
      return account.pendingDeletion
    },
    set pendingDeletion(value) {
      account.pendingDeletion = value
    },
    get library() {
      return readiness.library
    },
    set library(value) {
      readiness.library = value
    },
    get libraryStorage() {
      return readiness.libraryStorage
    },
    set libraryStorage(value) {
      readiness.libraryStorage = value
    },
    get syncPhase() {
      return account.syncPhase
    },
    set syncPhase(value) {
      account.syncPhase = value
    },
    get syncError() {
      return account.syncError
    },
    set syncError(value) {
      account.syncError = value
    },
    get isolatedWork() {
      return account.isolatedWork
    },
    set isolatedWork(value) {
      account.isolatedWork = value
    },
    get ownershipStopped() {
      return account.ownershipStopped
    },
    set ownershipStopped(value) {
      account.ownershipStopped = value
    },
    get syncRetryAfterAt() {
      return account.syncRetryAfterAt
    },
    set syncRetryAfterAt(value) {
      account.syncRetryAfterAt = value
    },
    get lastSyncedAt() {
      return account.lastSyncedAt
    },
    set lastSyncedAt(value) {
      account.lastSyncedAt = value
    },
    get pendingCount() {
      return account.pendingCount
    },
    set pendingCount(value) {
      account.pendingCount = value
    },
    get failedCount() {
      return account.failedCount
    },
    set failedCount(value) {
      account.failedCount = value
    },
    get conflictCount() {
      return account.conflictCount
    },
    set conflictCount(value) {
      account.conflictCount = value
    },
    get pullIncomplete() {
      return account.pullIncomplete
    },
    set pullIncomplete(value) {
      account.pullIncomplete = value
    },
    get resyncRequired() {
      return account.resyncRequired
    },
    set resyncRequired(value) {
      account.resyncRequired = value
    },
    get deviceLabel() {
      return account.deviceLabel
    },
    set deviceLabel(value) {
      account.deviceLabel = value
    },
  }
}

/** Wires every readiness and account signal into the stores (PLAN.md §6.1, A3 PLAN.md §4.5). */
export function startReadiness(
  store: ReadinessStore,
  env: ReadinessEnvironment,
  accountStore: AccountStore,
): ReadinessRuntime {
  const { window: win } = env
  const registry = createDeviceRegistry(env.deps, {}, env.freshReplica)
  // Web Locks are missing in some older browsers; the commit precondition covers them (§4.5).
  const locks = (win.navigator as Partial<Pick<Navigator, 'locks'>>).locks
  const initialPerformance = env.initialPerformance ?? false
  store.performanceActive = initialPerformance
  let launched = false
  /** Persisted pageshow needs an unthrottled `run('pageshow')` once ownership is verified. */
  let pendingPageShowRun = false
  let pageHidden = false
  let resumeEpoch = 0
  let activeVerifyCount = 0
  const clearResumeGate = (): void => {
    store.resuming = false
    setPageSuspended(false)
  }

  const account = new AccountRuntime({
    state: accountState(store, accountStore),
    freshReplica: env.freshReplica,
    registry,
    indexedDb: env.deps,
    http: browserHttp(win),
    label: deviceLabel(win.navigator.userAgent, win.navigator.maxTouchPoints),
    online: () => win.navigator.onLine,
    navigate: (path) => {
      win.location.assign(path)
    },
    initialPerformance,
    onIdentityInvalidated: resetSongListOrigin,
    onOwnershipVerified: () => {
      if (pageHidden) return
      if (store.resuming) clearResumeGate()
      if (activeVerifyCount === 0 && launched && pendingPageShowRun) {
        const epoch = resumeEpoch
        void dispatchAfterVerification(epoch, null)
      }
    },
    ...(locks === undefined
      ? {}
      : {
          locks: {
            request: <T>(name: string, callback: () => Promise<T>) => locks.request(name, callback),
          },
          openLocks: {
            request: <T>(
              name: string,
              options: { readonly mode?: 'exclusive' | 'shared'; readonly ifAvailable?: boolean },
              callback: (lock: unknown) => Promise<T>,
            ) => locks.request(name, options, callback),
          },
        }),
    ...(typeof BroadcastChannel === 'function'
      ? { createChannel: (name: string) => new BroadcastChannel(name) }
      : {}),
  })

  const dispatchAfterVerification = async (
    epoch: number,
    fallbackTrigger: 'visible' | 'online' | 'storage-retry' | null,
  ): Promise<void> => {
    if (epoch !== resumeEpoch || pageHidden || store.resuming) return
    if (!launched) {
      launched = true
      pendingPageShowRun = false
      await account.run('launch')
      return
    }
    if (pendingPageShowRun) {
      pendingPageShowRun = false
      await account.run('pageshow')
      return
    }
    if (fallbackTrigger === null) return
    // Skip automatic online retry while performing (C1 PERF-08, AM5); never unpause enrollment (C2 AM6).
    if (fallbackTrigger === 'storage-retry' && account.isPerformanceActive()) return
    await account.run(fallbackTrigger)
  }

  const verifyCurrentOwnership = async (
    epoch: number,
    reacquireLocks: boolean,
    reopenLibrary = false,
  ): Promise<boolean> => {
    activeVerifyCount += 1
    try {
      if (reacquireLocks) {
        const lockOk = await account.resumeAfterPageShow()
        if (epoch !== resumeEpoch) return false
        if (!lockOk) {
          store.libraryStorage = 'unavailable'
          store.library = 'unknown'
          return false
        }
      }
      await account.drainPendingDeletions()
      if (epoch !== resumeEpoch) return false
      const verified = reopenLibrary ? await account.retryLibrary() : await account.refresh()
      if (epoch !== resumeEpoch) return false
      if (verified && !pageHidden && store.resuming) clearResumeGate()
      return verified
    } finally {
      activeVerifyCount -= 1
    }
  }

  const onDatabase = (state: DatabaseState): void => {
    store.database = asDeviceState(state)
    if (state !== 'open') {
      store.library = 'unknown'
      return
    }
    const epoch = resumeEpoch
    void (async () => {
      const verified = await verifyCurrentOwnership(epoch, store.resuming || pendingPageShowRun)
      if (epoch !== resumeEpoch) return
      if (!launched) {
        if (store.resuming) return
        launched = true
        pendingPageShowRun = false
        await account.run('launch')
        return
      }
      if ((verified || !store.resuming) && pendingPageShowRun) {
        await dispatchAfterVerification(epoch, null)
      }
    })()
  }
  const unsubscribeDatabase = registry.subscribe(onDatabase)

  const swContainer = 'serviceWorker' in win.navigator ? win.navigator.serviceWorker : undefined
  const shell = new ShellTracker({
    container: swContainer,
    enabled: env.serviceWorkerEnabled,
    buildId: env.buildId,
    register: registerServiceWorker,
  })
  const unsubscribeShell = shell.subscribe((state) => {
    store.shell = state
  })
  const unsubscribeUpdateReady = shell.subscribeUpdateReady((info) => {
    store.updateReady = info.ready
    store.waitingBuildId = info.buildId
  })

  // Fallback for environments without Web Locks: answer waiting-worker CHECK_PERFORMING probes.
  const onSwMessage = (event: MessageEvent<unknown>): void => {
    const req = parseCheckPerforming(event.data)
    const port = event.ports[0]
    if (req === null || port === undefined) return
    port.postMessage(performingStatusMessage(req.nonce, account.isPerformanceActive()))
  }
  swContainer?.addEventListener('message', onSwMessage)

  const onOnline = (): void => {
    store.online = true
    if (store.resuming || pendingPageShowRun) {
      if (registry.state !== 'open') return
      const epoch = resumeEpoch
      void (async () => {
        const verified = await verifyCurrentOwnership(epoch, true)
        if (epoch !== resumeEpoch || store.resuming) return
        if (verified || pendingPageShowRun) {
          await dispatchAfterVerification(epoch, verified ? 'online' : null)
        }
      })()
      return
    }
    void account.drainPendingDeletions().then(() => account.run('online'))
  }
  const onOffline = (): void => {
    store.online = false
  }
  // Another tab may have switched accounts or finished a download while this one was hidden.
  const onVisible = (): void => {
    if (win.document.visibilityState !== 'visible' || registry.state !== 'open') return
    const epoch = resumeEpoch
    void (async () => {
      const verified = await verifyCurrentOwnership(epoch, store.resuming || pendingPageShowRun)
      if (epoch !== resumeEpoch) return
      if (store.resuming && !verified) return
      if (verified || pendingPageShowRun) {
        await dispatchAfterVerification(epoch, verified ? 'visible' : null)
      }
    })()
  }
  const onPageHide = (event: PageTransitionEvent): void => {
    if (!event.persisted) return
    resetSongListOrigin()
    // Keep mounted forms, dialogs, and editors gated until `pageshow` explicitly verifies ownership.
    resumeEpoch += 1
    pageHidden = true
    pendingPageShowRun = false
    store.resuming = true
    setPageSuspended(true)
    account.suspend()
  }
  const onPageShow = (event: PageTransitionEvent): void => {
    // A restored page re-acquires open locks and resumes a run the pagehide stopped (A3 §4.5, C2 AUTH-06).
    if (!event.persisted) return
    resetSongListOrigin()
    resumeEpoch += 1
    pageHidden = false
    store.resuming = true
    setPageSuspended(true)
    pendingPageShowRun = true
    if (registry.state === 'open') onDatabase('open')
  }
  store.online = win.navigator.onLine
  win.addEventListener('online', onOnline)
  win.addEventListener('offline', onOffline)
  win.document.addEventListener('visibilitychange', onVisible)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('pageshow', onPageShow)

  // Suspend the active library on persisted pagehide; NEVER resume it ahead of `pageshow` lock
  // re-acquisition & ownership recheck (`onDatabase('open')` handles resume after lock gate).
  const activeLibrary = {
    suspend: () => account.library?.suspend(),
    resume: () => undefined,
  }
  const unbindLifecycle = bindPageLifecycle(win, [registry, activeLibrary])

  store.connect({
    retryShell: () => shell.retry(),
    recheckShell: () => shell.recheck(),
    retryStorage: async () => {
      const epoch = resumeEpoch
      await registry.open()
      if (registry.state !== 'open' || epoch !== resumeEpoch) return
      const verified = await verifyCurrentOwnership(
        epoch,
        store.resuming || pendingPageShowRun,
        true,
      )
      if (epoch !== resumeEpoch) return
      if (store.resuming && !verified) return
      if (verified || pendingPageShowRun) {
        await dispatchAfterVerification(epoch, verified ? 'storage-retry' : null)
      }
    },
    reload: reloadApp,
    applyUpdate: () =>
      applyWaitingUpdate({
        container: swContainer,
        waiting: () => shell.waitingWorker(),
        isPerformanceRoute: () => account.isPerformanceActive(),
        reload: reloadApp,
      }),
    setPerformanceActive: (active) => {
      account.setPerformanceActive(active)
    },
  })
  accountStore.connect({
    tryAgain: () => account.run('try-again'),
    signIn: () => account.signIn(),
    signOut: () => {
      account.signOut()
    },
    switchAccount: (...args) => account.switchAccount(...args),
    removeLocalData: (shownFrom, shownLibrary, shownOutboxToken, shownOutboxCount, stillAsShown) =>
      account.removeLocalData(
        shownFrom,
        shownLibrary,
        shownOutboxToken,
        shownOutboxCount,
        stillAsShown,
      ),
    readOutboxToken: () => account.readCurrentOutboxToken(),
    retryPendingRemovals: () => account.retryPendingRemovals(),
    syncNow: () => account.syncNow(),
    notifyLocalChange: () => {
      account.notifyLocalChange()
    },
    pauseAutoSync: () => account.pauseAutoSync(),
    broadcastPerformanceEnded: () => {
      account.broadcastPerformanceEnded()
    },
  })

  void registry.open()
  void shell.start()
  void requestPersistence(win.navigator.storage).then((result) => {
    store.persisted = result.persisted
  })
  void estimateStorage(win.navigator.storage).then((estimate) => {
    store.storageEstimate = estimate
  })

  const libraryLocks: LockRequester | undefined =
    locks === undefined
      ? undefined
      : { request: (name, options, work) => locks.request(name, options, work) }
  const libraryAccess: LibraryAccess = {
    library: () => account.library,
    registry: () => registry.db,
    registryHandle: () => registry,
    ...(libraryLocks === undefined ? {} : { locks: libraryLocks }),
  }

  return {
    registry,
    shell,
    account,
    libraryAccess,
    stop(): void {
      unsubscribeDatabase()
      unsubscribeShell()
      unsubscribeUpdateReady()
      swContainer?.removeEventListener('message', onSwMessage)
      unbindLifecycle()
      win.removeEventListener('online', onOnline)
      win.removeEventListener('offline', onOffline)
      win.document.removeEventListener('visibilitychange', onVisible)
      win.removeEventListener('pagehide', onPageHide)
      win.removeEventListener('pageshow', onPageShow)
      store.resuming = false
      setPageSuspended(false)
      shell.stop()
      account.stop()
      registry.dispose()
    },
  }
}
