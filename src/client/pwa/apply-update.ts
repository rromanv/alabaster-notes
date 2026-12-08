import {
  beginUpdateHold,
  confirmedSwitchRunning,
  flushAll,
  hasDirtyForms,
  hasRecoveries,
  unsavedEditors,
} from '@/editor/unsaved'
import {
  applyUpdateMessage,
  parseUpdateApplied,
  PERFORMING_LOCK,
  type UpdateAppliedMessage,
} from '@/pwa/protocol'

export type ApplyUpdateOutcome =
  | { readonly kind: 'reloading' }
  | { readonly kind: 'unsaved' }
  | { readonly kind: 'performing' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'unavailable' }

interface LockSnapshotLike {
  readonly held?: readonly { readonly name?: string; readonly mode?: string }[]
}

interface LockManagerLike {
  request<T>(
    name: string,
    options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>
  query?(): Promise<LockSnapshotLike>
}

export interface ApplyUpdateDeps {
  readonly container: ServiceWorkerContainer | undefined
  readonly waiting: () => { readonly worker: ServiceWorker; readonly buildId: string } | null
  readonly isPerformanceRoute: () => boolean
  readonly reload: () => void
  readonly locks?: LockManagerLike | null
  readonly createChannel?: () => MessageChannel
  readonly createNonce?: () => string
  readonly messageTimeoutMs?: number
  readonly controllerTimeoutMs?: number
}

const DEFAULT_MESSAGE_TIMEOUT_MS = 3_000
const DEFAULT_CONTROLLER_TIMEOUT_MS = 2_000

let inFlight: Promise<ApplyUpdateOutcome> | null = null

function hasAnyUnsavedWork(): boolean {
  return unsavedEditors().length > 0 || hasDirtyForms() || hasRecoveries()
}

function resolveLocks(deps: ApplyUpdateDeps): LockManagerLike | null {
  if ('locks' in deps) return deps.locks ?? null
  if (typeof navigator !== 'undefined' && 'locks' in navigator) {
    const candidate = (navigator as { locks?: unknown }).locks as
      | Partial<LockManagerLike>
      | undefined
    if (candidate !== undefined && typeof candidate.request === 'function') {
      return candidate as LockManagerLike
    }
  }
  return null
}

async function classifyBusyLock(locks: LockManagerLike): Promise<'performing' | 'busy'> {
  if (typeof locks.query !== 'function') return 'performing'
  try {
    const snapshot = await locks.query()
    const hasPerformer = (snapshot.held ?? []).some(
      (lock) => lock.name === PERFORMING_LOCK && lock.mode === 'shared',
    )
    return hasPerformer ? 'performing' : 'busy'
  } catch {
    return 'performing'
  }
}

async function sendApplyUpdate(
  worker: ServiceWorker,
  buildId: string,
  deps: ApplyUpdateDeps,
): Promise<UpdateAppliedMessage | null> {
  const nonce = deps.createNonce?.() ?? crypto.randomUUID()
  const channel = deps.createChannel?.() ?? new MessageChannel()
  const timeoutMs = deps.messageTimeoutMs ?? DEFAULT_MESSAGE_TIMEOUT_MS
  const reply = await new Promise<UpdateAppliedMessage | null>((resolve) => {
    const timer = setTimeout(() => {
      resolve(null)
    }, timeoutMs)
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      clearTimeout(timer)
      resolve(parseUpdateApplied(event.data, nonce))
    }
    try {
      worker.postMessage(applyUpdateMessage(nonce, buildId), [channel.port2])
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
  channel.port1.onmessage = null
  channel.port1.close()
  return reply
}

/**
 * User-triggered Refresh for Update Ready (C1 PLAN.md §5, AM1, AM2). Single-flight:
 * 1. Rejects immediately if on a performance route or an account switch is running.
 * 2. Flushes open editors and checks editors, dirty forms, and in-memory recoveries.
 * 3. Acquires the shared inert editor hold (`beginUpdateHold`) and rechecks unsaved state.
 * 4. Acquires exclusive `alabaster-performing` Web Lock (`ifAvailable: true`) when available,
 *    using `locks.query()` to distinguish another tab performing vs another tab mid-Refresh.
 * 5. Posts `APPLY_UPDATE` to the exact verified waiting worker and waits for `controllerchange`.
 * 6. Re-verifies controller identity, non-performance route, switch state, and unsaved state
 *    immediately before calling `reload()`.
 */
export function applyWaitingUpdate(deps: ApplyUpdateDeps): Promise<ApplyUpdateOutcome> {
  if (inFlight !== null) return Promise.resolve({ kind: 'busy' })
  const run = runApplyUpdate(deps).finally(() => {
    if (inFlight === run) inFlight = null
  })
  inFlight = run
  return run
}

async function runApplyUpdate(deps: ApplyUpdateDeps): Promise<ApplyUpdateOutcome> {
  const container = deps.container
  if (container === undefined || deps.isPerformanceRoute()) return { kind: 'unavailable' }
  if (confirmedSwitchRunning()) return { kind: 'busy' }

  const flushed = await flushAll()
  if (!flushed || hasAnyUnsavedWork()) return { kind: 'unsaved' }
  if (confirmedSwitchRunning()) return { kind: 'busy' }

  const hold = beginUpdateHold()
  if (hold === null) return { kind: 'busy' }

  const state = { reloaded: false }
  try {
    // Re-check once editors are inert so an edit typed during flush cannot be lost.
    if (hasAnyUnsavedWork()) return { kind: 'unsaved' }
    if (deps.isPerformanceRoute()) return { kind: 'unavailable' }

    const target = deps.waiting()
    if (target === null) return { kind: 'unavailable' }

    const executeActivation = async (): Promise<ApplyUpdateOutcome> => {
      if (deps.isPerformanceRoute() || confirmedSwitchRunning()) return { kind: 'busy' }
      if (hasAnyUnsavedWork()) return { kind: 'unsaved' }

      let resolveController!: (takenOver: boolean) => void
      const controllerTaken = new Promise<boolean>((resolve) => {
        resolveController = resolve
      })
      let controllerSettled = false
      const onControllerChange = (): void => {
        if (controllerSettled) return
        if (container.controller === target.worker) {
          controllerSettled = true
          container.removeEventListener('controllerchange', onControllerChange)
          resolveController(true)
        }
      }
      container.addEventListener('controllerchange', onControllerChange)

      const disarm = (): void => {
        if (!controllerSettled) {
          controllerSettled = true
          container.removeEventListener('controllerchange', onControllerChange)
          resolveController(false)
        }
      }

      const reply = await sendApplyUpdate(target.worker, target.buildId, deps)
      if (reply === null || !reply.ok) {
        disarm()
        if (reply?.reason === 'performing') return { kind: 'performing' }
        return { kind: 'unavailable' }
      }

      const timeoutMs = deps.controllerTimeoutMs ?? DEFAULT_CONTROLLER_TIMEOUT_MS
      const takenOver =
        container.controller === target.worker
          ? true
          : await new Promise<boolean>((resolve) => {
              const timer = setTimeout(() => {
                disarm()
                resolve(false)
              }, timeoutMs)
              void controllerTaken.then((ok) => {
                clearTimeout(timer)
                resolve(ok)
              })
            })
      disarm()

      if (!takenOver) return { kind: 'unavailable' }
      if (
        container.controller !== target.worker ||
        deps.isPerformanceRoute() ||
        confirmedSwitchRunning() ||
        hasAnyUnsavedWork()
      ) {
        return hasAnyUnsavedWork() ? { kind: 'unsaved' } : { kind: 'busy' }
      }
      state.reloaded = true
      deps.reload()
      return { kind: 'reloading' }
    }

    const locks = resolveLocks(deps)
    if (locks === null) {
      return await executeActivation()
    }
    return await locks.request(
      PERFORMING_LOCK,
      { mode: 'exclusive', ifAvailable: true },
      async (lock) => {
        if (lock === null) {
          const reason = await classifyBusyLock(locks)
          return { kind: reason }
        }
        return await executeActivation()
      },
    )
  } finally {
    if (!state.reloaded) hold.release()
  }
}

/** Test helper: resets single-flight state if a test aborted abnormally. */
export function resetApplyUpdateForTests(): void {
  inFlight = null
}
