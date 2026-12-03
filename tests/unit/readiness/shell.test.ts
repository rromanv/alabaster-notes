import { afterEach, describe, expect, it, vi } from 'vitest'

import { CHECK_PRECACHE, PRECACHE_STATUS, REPAIR_PRECACHE } from '@/pwa/protocol'
import type { ShellState } from '@/readiness/derive'
import { ShellTracker, type ShellTrackerOptions } from '@/readiness/shell'

import { manualTimers } from '../../support/idb'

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

describe('shell tracking', () => {
  it('is unsupported without a Service Worker API or in dev builds', async () => {
    const none = tracker(undefined)
    await none.shell.start()
    expect(none.shell.state).toBe('unsupported')

    const dev = tracker(new FakeContainer(new FakeRegistration()), { enabled: false })
    await dev.shell.start()
    expect(dev.shell.state).toBe('unsupported')
  })

  it('checks the controller when there is one', async () => {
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

  it('falls back to registration.active when the page has no controller', async () => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated')
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'verified')
    expect(registration.active.received).toHaveLength(1)
  })

  it('reports incomplete when entries are missing', async () => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated', { kind: 'status', missing: 1 })
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'incomplete')
  })

  it('reports outdated when the worker holds a different build', async () => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated', {
      kind: 'status',
      buildId: '20260101000001-bbbbbbbb',
    })
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'outdated')
  })

  it.each<[string, Reply]>([
    ['a malformed reply', { kind: 'malformed' }],
    ['an empty manifest', { kind: 'status', total: 0, missing: 0 }],
  ])('reports error for %s', async (_label, reply) => {
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated', reply)
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'error')
  })

  it('reports error when no reply arrives within 5 seconds', async () => {
    const timers = manualTimers()
    const registration = new FakeRegistration()
    registration.active = new FakeWorker('activated', { kind: 'silent' })
    const { shell } = tracker(new FakeContainer(registration), { timers })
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

  it('re-runs the check once the installing worker activates', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('installing')
    registration.installing = worker
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    expect(shell.state).toBe('installing')
    registration.installing = null
    registration.active = worker
    worker.become('activated')
    await settled(shell, 'verified')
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

  it('Try again calls register() again and coalesces repeated taps', async () => {
    const registration = new FakeRegistration()
    const container = new FakeContainer(registration)
    const { shell } = tracker(container)
    await shell.start()
    expect(shell.state).toBe('error')

    registration.active = new FakeWorker('activated')
    await Promise.all([shell.retry(), shell.retry(), shell.retry()])
    expect(container.registrations).toBe(2)
    await settled(shell, 'verified')
  })

  it('Try again on an incomplete app asks the worker to repair, without re-registering', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('activated', { kind: 'status', missing: 2 })
    registration.active = worker
    const container = new FakeContainer(registration)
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
    const registration = new FakeRegistration()
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1, repairable: false })
    registration.active = worker
    const { shell, states } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'incomplete')
    await shell.retry()
    expect(shell.state).toBe('incomplete')
    expect(states).toEqual(['incomplete', 'checking', 'incomplete'])
  })

  it('reports error when the repair reply is malformed', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    registration.active = worker
    const { shell } = tracker(new FakeContainer(registration))
    await shell.start()
    await settled(shell, 'incomplete')
    worker.reply = { kind: 'malformed' }
    await shell.retry()
    expect(shell.state).toBe('error')
  })

  it('re-checks without registering again, and reflects what is stored now', async () => {
    const registration = new FakeRegistration()
    const worker = new FakeWorker('activated')
    registration.active = worker
    const container = new FakeContainer(registration)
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
    const registration = new FakeRegistration()
    const worker = new FakeWorker('activated', { kind: 'status', missing: 1 })
    registration.active = worker
    const { shell } = tracker(new FakeContainer(registration))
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
    const evaluate = vi.spyOn(worker, 'postMessage')
    registration.installing = null
    registration.active = worker
    worker.become('activated')
    await settled(shell, 'verified')
    expect(evaluate).toHaveBeenCalledTimes(1)
  })
})
