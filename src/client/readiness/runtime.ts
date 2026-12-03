import { readLibraryStatus, createDeviceRegistry } from '@/db/device-db'
import type { IndexedDbDeps } from '@/db/factory'
import type { DatabaseState, ManagedDatabase } from '@/db/open'
import { bindPageLifecycle } from '@/db/page-lifecycle'
import { reloadApp } from '@/lib/reload'
import { registerServiceWorker } from '@/pwa/register'
import type { ReadinessStore } from '@/stores/readiness'

import type { DeviceDatabaseState } from './derive'
import { ShellTracker } from './shell'
import { estimateStorage, requestPersistence } from './storage'

export interface ReadinessRuntime {
  readonly registry: ManagedDatabase
  readonly shell: ShellTracker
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

/** Wires every readiness signal into the store (PLAN.md §6.1). */
export function startReadiness(store: ReadinessStore, env: ReadinessEnvironment): ReadinessRuntime {
  const { window: win } = env
  const registry = createDeviceRegistry(env.deps)
  let libraryRead = 0

  const onDatabase = (state: DatabaseState): void => {
    store.database = asDeviceState(state)
    const read = ++libraryRead
    const db = registry.db
    if (state !== 'open' || db === null) {
      store.library = 'unknown'
      return
    }
    readLibraryStatus(db).then(
      (status) => {
        if (read === libraryRead) store.library = status
      },
      () => {
        if (read !== libraryRead) return
        store.library = 'unknown'
        // Still "open" means the registry itself could not be read: a storage error
        // with Try Again, never an endless "Checking this device…" (PR Council R1).
        if (registry.state === 'open') registry.markUnavailable()
      },
    )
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
  }
  const onOffline = (): void => {
    store.online = false
  }
  store.online = win.navigator.onLine
  win.addEventListener('online', onOnline)
  win.addEventListener('offline', onOffline)

  const unbindLifecycle = bindPageLifecycle(win, [registry])

  store.connect({
    retryShell: () => shell.retry(),
    recheckShell: () => shell.recheck(),
    retryStorage: async () => {
      await registry.open()
    },
    reload: reloadApp,
  })

  void registry.open()
  void shell.start()
  void requestPersistence(win.navigator.storage).then((result) => {
    store.persisted = result.persisted
  })
  void estimateStorage(win.navigator.storage).then((estimate) => {
    store.storageEstimate = estimate
  })

  return {
    registry,
    shell,
    stop(): void {
      unsubscribeDatabase()
      unsubscribeShell()
      unbindLifecycle()
      win.removeEventListener('online', onOnline)
      win.removeEventListener('offline', onOffline)
      shell.stop()
      registry.dispose()
    },
  }
}
