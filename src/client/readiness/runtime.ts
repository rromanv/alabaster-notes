import { browserHttp } from '@/api/http'
import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { deviceLabel } from '@/bootstrap/device-label'
import { createDeviceRegistry } from '@/db/device-db'
import type { LibraryAccess, LockRequester } from '@/db/library/access'
import type { IndexedDbDeps } from '@/db/factory'
import type { DatabaseState, ManagedDatabase } from '@/db/open'
import { bindPageLifecycle } from '@/db/page-lifecycle'
import { reloadApp } from '@/lib/reload'
import { registerServiceWorker } from '@/pwa/register'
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
  readonly window: Window
  readonly deps: IndexedDbDeps
  /** False in dev builds, where no worker is built (shell reads `unsupported`). */
  readonly serviceWorkerEnabled: boolean
  readonly buildId: string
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
  }
}

/** Wires every readiness and account signal into the stores (PLAN.md §6.1, A3 PLAN.md §4.5). */
export function startReadiness(
  store: ReadinessStore,
  env: ReadinessEnvironment,
  accountStore?: AccountStore,
): ReadinessRuntime {
  const { window: win } = env
  const registry = createDeviceRegistry(env.deps)
  // Web Locks are missing in some older browsers; the commit precondition covers them (§4.5).
  const locks = (win.navigator as Partial<Pick<Navigator, 'locks'>>).locks
  const account = new AccountRuntime({
    state: accountStore === undefined ? detachedState(store) : accountState(store, accountStore),
    registry,
    indexedDb: env.deps,
    http: browserHttp(win),
    label: deviceLabel(win.navigator.userAgent, win.navigator.maxTouchPoints),
    online: () => win.navigator.onLine,
    navigate: (path) => {
      win.location.assign(path)
    },
    ...(locks === undefined
      ? {}
      : {
          locks: {
            request: <T>(name: string, callback: () => Promise<T>) => locks.request(name, callback),
          },
        }),
    ...(typeof BroadcastChannel === 'function'
      ? { createChannel: (name: string) => new BroadcastChannel(name) }
      : {}),
  })

  let launched = false
  /** A persisted pageshow waits for the registry to reopen before it resumes (PR #5 review). */
  let resumePending = false
  const onDatabase = (state: DatabaseState): void => {
    store.database = asDeviceState(state)
    if (state !== 'open') {
      store.library = 'unknown'
      return
    }
    void account.refresh().then(() => {
      if (!launched) {
        launched = true
        return account.run('launch')
      }
      if (resumePending) {
        resumePending = false
        return account.run('pageshow')
      }
      return undefined
    })
  }
  const unsubscribeDatabase = registry.subscribe(onDatabase)

  const shell = new ShellTracker({
    container: 'serviceWorker' in win.navigator ? win.navigator.serviceWorker : undefined,
    enabled: env.serviceWorkerEnabled,
    buildId: env.buildId,
    register: registerServiceWorker,
  })
  const unsubscribeShell = shell.subscribe((state) => {
    store.shell = state
  })

  const onOnline = (): void => {
    store.online = true
    void account.run('online')
  }
  const onOffline = (): void => {
    store.online = false
  }
  // Another tab may have switched accounts or finished a download while this one was hidden.
  const onVisible = (): void => {
    if (win.document.visibilityState !== 'visible' || registry.state !== 'open') return
    void account.refresh().then(() => account.run('visible'))
  }
  const onPageHide = (event: PageTransitionEvent): void => {
    if (event.persisted) account.suspend()
  }
  const onPageShow = (event: PageTransitionEvent): void => {
    // A restored page resumes a run the pagehide stopped; it is not throttled (§4.5). The
    // registry reopens on pageshow too, so the resume runs once it is open again.
    if (!event.persisted) return
    resumePending = true
    if (registry.state === 'open') onDatabase('open')
  }
  store.online = win.navigator.onLine
  win.addEventListener('online', onOnline)
  win.addEventListener('offline', onOffline)
  win.document.addEventListener('visibilitychange', onVisible)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('pageshow', onPageShow)

  // The active library changes with the account, so lifecycle reaches it through the runtime.
  const activeLibrary = {
    suspend: () => account.library?.suspend(),
    resume: () => account.library?.resume(),
  }
  const unbindLifecycle = bindPageLifecycle(win, [registry, activeLibrary])

  store.connect({
    retryShell: () => shell.retry(),
    recheckShell: () => shell.recheck(),
    retryStorage: async () => {
      await registry.open()
      if (registry.state !== 'open') return
      await account.retryLibrary()
      // Storage was what stopped enrollment: once it is back, carry on (PR #5 review).
      await account.run('try-again')
    },
    reload: reloadApp,
  })
  accountStore?.connect({
    tryAgain: () => account.run('try-again'),
    signIn: () => {
      account.signIn()
    },
    switchAccount: (targetUserId, shownOutbox) => account.switchAccount(targetUserId, shownOutbox),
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
      unbindLifecycle()
      win.removeEventListener('online', onOnline)
      win.removeEventListener('offline', onOffline)
      win.document.removeEventListener('visibilitychange', onVisible)
      win.removeEventListener('pagehide', onPageHide)
      win.removeEventListener('pageshow', onPageShow)
      shell.stop()
      account.stop()
      registry.dispose()
    },
  }
}

/** Account signals with nowhere to go but the readiness store (tests that need no account UI). */
function detachedState(readiness: ReadinessStore): AccountState {
  const state: Omit<AccountState, 'library' | 'libraryStorage'> = {
    profile: null,
    session: 'unknown',
    bootstrap: 'idle',
    progress: null,
    mismatch: null,
    counts: null,
    outbox: 0,
  }
  return Object.defineProperties(state, {
    library: {
      get: () => readiness.library,
      set: (value: AccountState['library']) => {
        readiness.library = value
      },
    },
    libraryStorage: {
      get: () => readiness.libraryStorage,
      set: (value: AccountState['libraryStorage']) => {
        readiness.libraryStorage = value
      },
    },
  }) as AccountState
}
