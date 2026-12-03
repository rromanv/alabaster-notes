import { afterEach, describe, expect, it, vi } from 'vitest'

import { CHECK_PRECACHE, PRECACHE_STATUS, REPAIR_PRECACHE } from '@/pwa/protocol'
import type { ShellState } from '@/readiness/derive'
import { ShellTracker, type ShellTrackerOptions } from '@/readiness/shell'

import { deferred, manualTimers } from '../../support/idb'

const PAGE_BUILD = '20260101000000-aaaaaaaa'

type Reply =
  | {
      kind: 'status'
      buildId?: string
      total?: number
      missing?: number
      /** False for a worker whose repair cannot save the missing files. */
      repairable?: boolean
    }
  | { kind: 'malformed' }
  | { kind: 'silent' }

/** A fake ServiceWorker that answers CHECK_PRECACHE on the transferred port. */
class FakeWorker extends EventTarget {
  state: ServiceWorkerState
  reply: Reply
  readonly received: unknown[] = []

  constructor(state: ServiceWorkerState, reply: Reply = { kind: 'status' }) {
    super()
    this.state = state
    this.reply = reply
  }

  postMessage(message: unknown, transfer: MessagePort[]): void {
    this.received.push(message)
    const [port] = transfer
    const { nonce, type } = message as { nonce: string; type: string }
    if (port === undefined || this.reply.kind === 'silent') return
    // A repair saves what it can: by default this fake repairs everything.
    if (
      type === REPAIR_PRECACHE &&
      this.reply.kind === 'status' &&
      this.reply.repairable !== false
    ) {
      this.reply = { ...this.reply, missing: 0 }
    }
    const data =
      this.reply.kind === 'malformed'
        ? { type: PRECACHE_STATUS, nonce, buildId: 7 }
        : {
            type: PRECACHE_STATUS,
            nonce,
            buildId: this.reply.buildId ?? PAGE_BUILD,
            total: this.reply.total ?? 18,
            missing: this.reply.missing ?? 0,
          }
    port.postMessage(data)
    port.close()
  }

  become(state: ServiceWorkerState): void {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null
  waiting: FakeWorker | null = null
  active: FakeWorker | null = null
}

class FakeContainer extends EventTarget {
  controller: FakeWorker | null = null
  registrations = 0
  readonly registration: FakeRegistration
  readonly failRegister: boolean

  constructor(registration: FakeRegistration, failRegister = false) {
    super()
    this.registration = registration
    this.failRegister = failRegister
  }
}

function tracker(
  container: FakeContainer | undefined,
  overrides: Partial<ShellTrackerOptions> = {},
): { shell: ShellTracker; states: ShellState[] } {
  const shell = new ShellTracker({
    container: container as unknown as ServiceWorkerContainer | undefined,
    enabled: true,
    buildId: PAGE_BUILD,
    register: (raw) => {
      const fake = raw as unknown as FakeContainer
      fake.registrations += 1
      return fake.failRegister
        ? Promise.reject(new Error('SecurityError'))
        : Promise.resolve(fake.registration as unknown as ServiceWorkerRegistration)
    },
    ...overrides,
  })
  const states: ShellState[] = []
  shell.subscribe((state) => states.push(state))
  trackers.push(shell)
  return { shell, states }
}

const trackers: ShellTracker[] = []
afterEach(() => {
  for (const shell of trackers.splice(0)) shell.stop()
})

async function settled(shell: ShellTracker, want: ShellState): Promise<void> {
  await vi.waitFor(() => {
    expect(shell.state).toBe(want)
  })
}

/** A worker that answers only when the test says so, to order replies precisely. */
class DeferredWorker extends EventTarget {
  state: ServiceWorkerState = 'activated'
  readonly pending: { type: string; nonce: string; port: MessagePort }[] = []

  postMessage(message: unknown, transfer: MessagePort[]): void {
    const { type, nonce } = message as { type: string; nonce: string }
    const [port] = transfer
    if (port !== undefined) this.pending.push({ type, nonce, port })
  }

  /** Answers the oldest (or newest) pending request of a type; false if none. */
  answer(type: string, missing: number, which: 'oldest' | 'newest' = 'oldest'): boolean {
    const matches = this.pending.filter((entry) => entry.type === type)
    const entry = which === 'oldest' ? matches[0] : matches.at(-1)
    if (entry === undefined) return false
    this.pending.splice(this.pending.indexOf(entry), 1)
    entry.port.postMessage({
      type: PRECACHE_STATUS,
      nonce: entry.nonce,
      buildId: PAGE_BUILD,
      total: 18,
      missing,
    })
    entry.port.close()
    return true
  }

  become(state: ServiceWorkerState): void {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

/** A page this worker controls (the usual case after the first launch). */
function controlledBy(worker: FakeWorker): FakeContainer {
  const registration = new FakeRegistration()
  registration.active = worker
  const container = new FakeContainer(registration)
  container.controller = worker
  return container
}

describe('shell tracking', () => {
  it('is unsupported without a Service Worker API or in dev builds', async () => {
    const none = tracker(undefined)
    await none.shell.start()
    expect(none.shell.state).toBe('unsupported')

    const dev = tracker(new FakeContainer(new FakeRegistration()), { enabled: false })
    await dev.shell.start()
    expect(dev.shell.state).toBe('unsupported')
  })

  it('checks the controller when there is one, and verifies a complete build', async () => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated', { kind: 'status', missing: 3 })
    const container = new FakeContainer(registration)
    container.controller = new FakeWorker('activated')
    const { shell } = tracker(container)
    await shell.start()
    await settled(shell, 'verified')
    expect(container.controller.received).toHaveLength(1)
    expect(registration.active.received).toHaveLength(0)
    expect(container.controller.received[0]).toMatchObject({ type: CHECK_PRECACHE })
  })

  it('calls a page loaded outside the worker detached, never verified (A9)', async () => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated')
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'detached')
    expect(registration.active.received).toHaveLength(1)
  })

  it('reports incomplete when entries are missing', async () => {
    const { shell } = tracker(
      controlledBy(new FakeWorker('activated', { kind: 'status', missing: 1 })),
    )
    await shell.start()
    await settled(shell, 'incomplete')
  })

  it('reports outdated when the worker holds a different, complete build', async () => {
    const worker = new FakeWorker('activated', {
      kind: 'status',
      buildId: '20260101000001-bbbbbbbb',
    })
    const { shell } = tracker(controlledBy(worker))
    await shell.start()
    await settled(shell, 'outdated')
  })

  it('puts missing files before a version mismatch, so Reload is never offered into a broken shell', async () => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated', {
      kind: 'status',
      buildId: '20260101000001-bbbbbbbb',
      missing: 1,
    })
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'incomplete')
  })

  it.each<[string, Reply]>([
    ['a malformed reply', { kind: 'malformed' }],
    ['an empty manifest', { kind: 'status', total: 0, missing: 0 }],
  ])('reports error for %s', async (_label, reply) => {
    const { shell } = tracker(controlledBy(new FakeWorker('activated', reply)))
    await shell.start()
    await settled(shell, 'error')
  })

  it('reports error when no reply arrives within 5 seconds', async () => {
    const timers = manualTimers()
    const { shell } = tracker(controlledBy(new FakeWorker('activated', { kind: 'silent' })), {
      timers,
    })
    const started = shell.start()
    await vi.waitFor(() => {
      expect(timers.pending).toHaveLength(1)
    })
    expect(timers.pending[0]?.ms).toBe(5_000)
    timers.runNext()
    await started
    expect(shell.state).toBe('error')
  })

  it('reports error for an empty registration', async () => {
    const { shell } = tracker(new FakeContainer(new FakeRegistration()))
    await shell.start()
    expect(shell.state).toBe('error')
  })

  it('reports error when register() rejects', async () => {
    const { shell } = tracker(new FakeContainer(new FakeRegistration(), true))
    await shell.start()
    expect(shell.state).toBe('error')
  })

  it('reports installing, then error when the install goes redundant with no active worker', async () => {
    const registration = new FakeRegistration()
    const installing = new FakeWorker('installing')
    registration.installing = installing
    const { shell, states } = tracker(new FakeContainer(registration))
    await shell.start()
    expect(shell.state).toBe('installing')
    registration.installing = null
    installing.become('redundant')
    expect(states).toEqual(['installing', 'error'])
  })

  it('first install: stays installing until the worker claims the page, then verifies', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('installing')
    registration.installing = worker
    const container = new FakeContainer(registration)
    const { shell, states } = tracker(container)
    await shell.start()
    expect(shell.state).toBe('installing')

    registration.installing = null
    registration.active = worker
    worker.become('activated')
    await vi.waitFor(() => {
      expect(worker.received).toHaveLength(1)
    })
    // Activated but not yet controlling this page: still "saving", never "detached".
    expect(shell.state).toBe('installing')

    container.controller = worker
    container.dispatchEvent(new Event('controllerchange'))
    await settled(shell, 'verified')
    expect(states).toEqual(['installing', 'verified'])
  })

  it('discards a stale reply after controllerchange', async () => {
    const timers = manualTimers()
    const registration = new FakeRegistration()
    const stale = new FakeWorker('activated', { kind: 'silent' })
    registration.active = stale
    const container = new FakeContainer(registration)
    const { shell, states } = tracker(container, { timers })
    void shell.start()
    await vi.waitFor(() => {
      expect(stale.received).toHaveLength(1)
    })

    // A new controller takes over and reports outdated; the old check then times out.
    container.controller = new FakeWorker('activated', {
      kind: 'status',
      buildId: '20260101000001-bbbbbbbb',
    })
    container.dispatchEvent(new Event('controllerchange'))
    await settled(shell, 'outdated')
    timers.runNext() // the stale check's timeout fires
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(shell.state).toBe('outdated')
    expect(states).not.toContain('error')
  })

  it('only the newest request decides: an older reply never overwrites newer evidence', async () => {
    const worker = new DeferredWorker()
    const registration = new FakeRegistration()
    registration.active = worker as unknown as FakeWorker
    const container = new FakeContainer(registration)
    container.controller = worker as unknown as FakeWorker
    const { shell, states } = tracker(container)
    void shell.start()
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(1)
    })
    void shell.recheck()
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(2)
    })
    expect(worker.answer(CHECK_PRECACHE, 1, 'newest')).toBe(true)
    await settled(shell, 'incomplete')
    expect(worker.answer(CHECK_PRECACHE, 0, 'oldest')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(shell.state).toBe('incomplete')
    expect(states).not.toContain('verified')
  })

  it('still tracks the registration when the controller appears before register() resolves', async () => {
    const worker = new DeferredWorker()
    const registration = new FakeRegistration()
    const container = new FakeContainer(registration)
    const pending = deferred<ServiceWorkerRegistration>()
    const { shell } = tracker(container, { register: () => pending.promise })
    const starting = shell.start()
    container.controller = worker as unknown as FakeWorker
    registration.active = worker as unknown as FakeWorker
    container.dispatchEvent(new Event('controllerchange'))
    pending.resolve(registration as unknown as ServiceWorkerRegistration)
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(1)
    })
    expect(worker.answer(CHECK_PRECACHE, 0)).toBe(true)
    await starting
    expect(shell.state).toBe('verified')
  })

  it('ignores a late statechange from an earlier worker after the page is controlled', async () => {
    const worker = new DeferredWorker()
    worker.state = 'installing'
    const registration = new FakeRegistration()
    registration.installing = worker as unknown as FakeWorker
    const container = new FakeContainer(registration)
    const { shell, states } = tracker(container)
    await shell.start()
    expect(shell.state).toBe('installing')

    registration.installing = null
    registration.active = worker as unknown as FakeWorker
    worker.state = 'activating'
    container.controller = worker as unknown as FakeWorker
    container.dispatchEvent(new Event('controllerchange'))
    worker.become('activated') // an echo of the same activation
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(1)
    })
    expect(worker.answer(CHECK_PRECACHE, 1, 'newest')).toBe(true)
    await settled(shell, 'incomplete')
    expect(worker.answer(CHECK_PRECACHE, 0)).toBe(false)
    expect(states).not.toContain('verified')
  })

  it('defers worker lifecycle events during a repair, then re-checks once', async () => {
    const worker = new DeferredWorker()
    const registration = new FakeRegistration()
    registration.active = worker as unknown as FakeWorker
    const container = new FakeContainer(registration)
    container.controller = worker as unknown as FakeWorker
    const { shell } = tracker(container)
    void shell.start()
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(1)
    })
    expect(worker.answer(CHECK_PRECACHE, 2)).toBe(true)
    await settled(shell, 'incomplete')

    const repair = shell.retry()
    await vi.waitFor(() => {
      expect(worker.pending.map((entry) => entry.type)).toEqual([REPAIR_PRECACHE])
    })
    container.dispatchEvent(new Event('controllerchange'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    // The event did not start a competing check while the repair runs.
    expect(worker.pending.map((entry) => entry.type)).toEqual([REPAIR_PRECACHE])

    expect(worker.answer(REPAIR_PRECACHE, 0)).toBe(true)
    await vi.waitFor(() => {
      expect(worker.pending.map((entry) => entry.type)).toEqual([CHECK_PRECACHE])
    })
    expect(worker.answer(CHECK_PRECACHE, 0)).toBe(true)
    await repair
    await settled(shell, 'verified')
  })

  it('Try again calls register() again and coalesces repeated taps', async () => {
    const registration = new FakeRegistration()
    const container = new FakeContainer(registration)
    const { shell } = tracker(container)
    await shell.start()
    expect(shell.state).toBe('error')

    const worker = new FakeWorker('activated')
    registration.active = worker
    container.controller = worker
    await Promise.all([shell.retry(), shell.retry(), shell.retry()])
    expect(container.registrations).toBe(2)
    await settled(shell, 'verified')
  })

  it('Try again on an incomplete app asks the worker to repair, without re-registering', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 2 })
    const container = controlledBy(worker)
    const { shell, states } = tracker(container)
    await shell.start()
    await settled(shell, 'incomplete')

    await Promise.all([shell.retry(), shell.retry()])
    expect(container.registrations).toBe(1)
    expect(worker.received.map((message) => (message as { type: string }).type)).toEqual([
      CHECK_PRECACHE,
      REPAIR_PRECACHE,
    ])
    await settled(shell, 'verified')
    expect(states).toEqual(['incomplete', 'checking', 'verified'])
  })

  it('stays incomplete when the repair cannot save every file', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1, repairable: false })
    const { shell, states } = tracker(controlledBy(worker))
    await shell.start()
    await settled(shell, 'incomplete')
    await shell.retry()
    expect(shell.state).toBe('incomplete')
    expect(states).toEqual(['incomplete', 'checking', 'incomplete'])
  })

  it('reports error when the repair reply is malformed', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const { shell } = tracker(controlledBy(worker))
    await shell.start()
    await settled(shell, 'incomplete')
    worker.reply = { kind: 'malformed' }
    await shell.retry()
    expect(shell.state).toBe('error')
  })

  it('re-checks without registering again, and reflects what is stored now', async () => {
    const worker = new FakeWorker('activated')
    const container = controlledBy(worker)
    const { shell, states } = tracker(container)
    await shell.start()
    await settled(shell, 'verified')

    // A file goes missing (for example, evicted); the next re-check says so.
    worker.reply = { kind: 'status', missing: 1 }
    await shell.recheck()
    expect(shell.state).toBe('incomplete')
    expect(container.registrations).toBe(1)
    // Re-checks never flash "checking".
    expect(states).toEqual(['verified', 'incomplete'])
  })

  it('a re-check during Try Again shares it instead of discarding its reply', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const { shell } = tracker(controlledBy(worker))
    await shell.start()
    await settled(shell, 'incomplete')
    const retry = shell.retry()
    expect(shell.recheck()).toBe(retry)
    await retry
    expect(shell.state).toBe('verified')
  })

  it('a re-check before any registration is a no-op', async () => {
    const { shell } = tracker(new FakeContainer(new FakeRegistration(), true))
    await shell.recheck()
    expect(shell.state).toBe('checking')
  })

  it('never stacks statechange listeners on the same installing worker', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('installing')
    registration.installing = worker
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await shell.recheck()
    await shell.recheck()
    const posts = vi.spyOn(worker, 'postMessage')
    registration.installing = null
    registration.active = worker
    worker.become('activated')
    await vi.waitFor(() => {
      expect(posts).toHaveBeenCalledTimes(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(posts).toHaveBeenCalledTimes(1)
  })
})

describe('PR Council Round 2: workers that change underneath a request', () => {
  it('Try Again that gets the same installing worker back still sees it go redundant', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('installing')
    registration.installing = worker
    const container = new FakeContainer(registration)
    const { shell } = tracker(container)
    await shell.start()
    expect(shell.state).toBe('installing')

    await shell.retry() // registers again: same registration, same installing worker
    expect(container.registrations).toBe(2)
    expect(shell.state).toBe('installing')
    registration.installing = null
    worker.become('redundant')
    expect(shell.state).toBe('error')
  })

  it('a repair reply from the old worker never applies after a new worker takes the page', async () => {
    const old = new DeferredWorker()
    const registration = new FakeRegistration()
    registration.active = old as unknown as FakeWorker
    const container = new FakeContainer(registration)
    const { shell, states } = tracker(container)
    void shell.start()
    await vi.waitFor(() => {
      expect(old.pending).toHaveLength(1)
    })
    expect(old.answer(CHECK_PRECACHE, 2)).toBe(true)
    await settled(shell, 'incomplete')

    const repair = shell.retry()
    await vi.waitFor(() => {
      expect(old.pending.map((entry) => entry.type)).toEqual([REPAIR_PRECACHE])
    })
    // B claims the page while A's repair is still running; B is missing a file.
    const next = new FakeWorker('activated', { kind: 'status', missing: 1 })
    registration.active = next
    container.controller = next
    container.dispatchEvent(new Event('controllerchange'))
    await vi.waitFor(() => {
      expect(next.received).toHaveLength(1)
    })
    // A's repair now reports everything saved, about A, for a page A no longer serves.
    expect(old.answer(REPAIR_PRECACHE, 0)).toBe(true)
    await repair
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(shell.state).toBe('incomplete')
    expect(states).not.toContain('detached')
    expect(states).not.toContain('verified')
  })

  it('a reply is re-checked when the page became controlled while it was pending', async () => {
    const worker = new DeferredWorker()
    const registration = new FakeRegistration()
    registration.active = worker as unknown as FakeWorker
    const container = new FakeContainer(registration)
    const { shell, states } = tracker(container)
    void shell.start()
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(1)
    })
    // The same worker claims the page before its uncontrolled-page reply arrives.
    container.controller = worker as unknown as FakeWorker
    expect(worker.answer(CHECK_PRECACHE, 0)).toBe(true)
    await vi.waitFor(() => {
      expect(worker.pending).toHaveLength(1)
    })
    expect(worker.answer(CHECK_PRECACHE, 0, 'newest')).toBe(true)
    await settled(shell, 'verified')
    expect(states).not.toContain('detached')
  })
})

const OTHER_BUILD = '20260101000001-bbbbbbbb'

/** A waiting worker that finished installing a complete copy of another build. */
function waitingOther(): FakeWorker {
  return new FakeWorker('installed', { kind: 'status', buildId: OTHER_BUILD })
}

describe('PR Council Rounds 2–3: another version waits while this one is missing files', () => {
  it('is superseded when the waiting worker confirms a complete copy of another build', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const container = controlledBy(worker)
    const waiting = waitingOther()
    container.registration.waiting = waiting
    const { shell } = tracker(container)
    await shell.start()
    await settled(shell, 'superseded')
    expect(waiting.received).toMatchObject([{ type: CHECK_PRECACHE }])
  })

  it('moves from incomplete to superseded when an update finishes saving', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const container = controlledBy(worker)
    const { registration } = container
    const { shell, states } = tracker(container)
    await shell.start()
    await settled(shell, 'incomplete')

    const update = new FakeWorker('installing', { kind: 'status', buildId: OTHER_BUILD })
    registration.installing = update
    registration.dispatchEvent(new Event('updatefound'))
    registration.installing = null
    registration.waiting = update
    update.become('installed')
    await settled(shell, 'superseded')
    expect(states).toEqual(['incomplete', 'superseded'])
  })

  it('watches an update that was already installing when tracking started (no updatefound)', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const container = controlledBy(worker)
    const { registration } = container
    const update = new FakeWorker('installing', { kind: 'status', buildId: OTHER_BUILD })
    registration.installing = update
    const { shell } = tracker(container)
    await shell.start()
    await settled(shell, 'incomplete')

    registration.installing = null
    registration.waiting = update
    update.become('installed')
    await settled(shell, 'superseded')
  })

  it.each<[string, Reply]>([
    ['is missing files too', { kind: 'status', buildId: OTHER_BUILD, missing: 2 }],
    ['holds the same build (a rollback to the serving version)', { kind: 'status' }],
    ['does not answer', { kind: 'silent' }],
  ])('stays incomplete, with Try Again, when the waiting worker %s', async (_label, reply) => {
    const timers = manualTimers()
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const container = controlledBy(worker)
    container.registration.waiting = new FakeWorker('installed', reply)
    const { shell } = tracker(container, { timers })
    const started = shell.start()
    if (reply.kind === 'silent') {
      await vi.waitFor(() => {
        expect(timers.pending).toHaveLength(1)
      })
      timers.runNext()
    }
    await started
    expect(shell.state).toBe('incomplete')
  })

  it('stays incomplete while the update is still installing, and verifies when nothing is missing', async () => {
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const container = controlledBy(worker)
    container.registration.waiting = new FakeWorker('installing')
    const { shell } = tracker(container)
    await shell.start()
    await settled(shell, 'incomplete')

    const complete = controlledBy(new FakeWorker('activated'))
    complete.registration.waiting = waitingOther()
    const other = tracker(complete)
    await other.shell.start()
    await settled(other.shell, 'verified')
  })
})

describe('PR Council Round 3: Try Again after another worker takes the page', () => {
  it('ends the voided repair at once, and the next Try Again repairs the new worker', async () => {
    const old = new DeferredWorker() // never answers its repair
    const registration = new FakeRegistration()
    registration.active = old as unknown as FakeWorker
    const container = new FakeContainer(registration)
    const { shell } = tracker(container)
    void shell.start()
    await vi.waitFor(() => {
      expect(old.pending).toHaveLength(1)
    })
    expect(old.answer(CHECK_PRECACHE, 2)).toBe(true)
    await settled(shell, 'incomplete')

    const voided = shell.retry()
    await vi.waitFor(() => {
      expect(old.pending.map((entry) => entry.type)).toEqual([REPAIR_PRECACHE])
    })
    const next = new FakeWorker('activated', { kind: 'status', missing: 1 })
    registration.active = next
    container.controller = next
    container.dispatchEvent(new Event('controllerchange'))
    await settled(shell, 'incomplete')
    // The voided repair settles now, not after the 60-second repair timeout.
    await voided

    await shell.retry()
    expect(next.received.map((message) => (message as { type: string }).type)).toContain(
      REPAIR_PRECACHE,
    )
    await settled(shell, 'verified')
  })
})
