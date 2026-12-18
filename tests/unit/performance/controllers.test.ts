import { afterEach, describe, expect, it, vi } from 'vitest'

import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { createDeviceRegistry } from '@/db/device-db'
import {
  keep,
  registerDirtyForm,
  registerEditor,
  resetUnsaved,
  type OpenEditor,
} from '@/editor/unsaved'
import { formatAppVersion } from '@/lib/version'
import { layoutChart, parseChart, transposeSource } from '@/music'
import { AutoScroller, type ScrollableElement } from '@/performance/auto-scroll'
import { resolvePerformanceDisplay, supportsCapoFor } from '@/performance/key-state'
import { PerformingLock } from '@/performance/performing-lock'
import { createSwipeHandler } from '@/performance/swipe'
import { WakeLockController, type WakeLockSentinelLike } from '@/performance/wake-lock'
import { applyWaitingUpdate, resetApplyUpdateForTests } from '@/pwa/apply-update'
import {
  APPLY_UPDATE,
  CHECK_PRECACHE,
  PERFORMING_LOCK,
  PRECACHE_STATUS,
  UPDATE_APPLIED,
  parseCheckPerforming,
  performingStatusMessage,
} from '@/pwa/protocol'
import { ShellTracker } from '@/readiness/shell'
import { installBuild } from '@/sw/install'
import { handleApplyUpdate } from '@/sw/messages'

import { fakeApi } from '../../support/fake-api'
import { deferred, freshIndexedDb } from '../../support/idb'
import { BUILD_B, installOptions, workerHarness } from '../sw/harness'

afterEach(() => {
  resetUnsaved()
  resetApplyUpdateForTests()
})

class FakeScrollable extends EventTarget implements ScrollableElement {
  scrollTop = 0
  scrollHeight = 1000
  clientHeight = 300
}

class FakeDoc extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible'
}

describe('AutoScroller (PERF-05)', () => {
  it('accumulates fractional pixels, pauses on manual scroll/visibility/bottom, and resets to top', () => {
    let nextId = 1
    const frames = new Map<number, (now: number) => void>()
    const doc = new FakeDoc()
    const scroller = new AutoScroller({
      requestFrame: (cb) => {
        const id = nextId++
        frames.set(id, cb)
        return id
      },
      cancelFrame: (id) => {
        frames.delete(id)
      },
      doc,
    })

    const step = (now: number): void => {
      const pending = [...frames.entries()]
      frames.clear()
      for (const [, cb] of pending) cb(now)
    }

    const el = new FakeScrollable()
    scroller.attach(el)
    scroller.setSpeed(1) // 12 px/s -> 0.192 px per 16ms frame
    scroller.start()
    expect(scroller.running).toBe(true)

    step(0)
    // Several small 16ms frames accumulate fractional carry until whole pixels advance
    for (let t = 16; t <= 160; t += 16) step(t)
    expect(el.scrollTop).toBeGreaterThan(0)

    // Deliberate wheel pauses immediately
    el.dispatchEvent(new Event('wheel'))
    expect(scroller.running).toBe(false)

    // Restart and pause on visibility hidden
    scroller.start()
    expect(scroller.running).toBe(true)
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(scroller.running).toBe(false)

    // Auto-pause at bottom
    doc.visibilityState = 'visible'
    el.scrollTop = 695
    scroller.setSpeed(10)
    scroller.start()
    step(0)
    step(100)
    expect(el.scrollTop).toBe(700)
    expect(scroller.running).toBe(false)

    // Reset scrolls back to top
    scroller.reset()
    expect(el.scrollTop).toBe(0)

    // Timed {duration} mode paces dynamically to scrollHeight - clientHeight, adapts on resize,
    // ignores sub-30s values, and pauses cleanly when maxTop shrinks to 0
    scroller.setDurationSeconds(10)
    expect(scroller.durationSeconds).toBeNull()
    scroller.setDurationSeconds(70) // 700 px / 70 s = 10 px/s
    expect(scroller.durationSeconds).toBe(70)
    expect(scroller.currentPxPerSec()).toBe(10)
    scroller.start()
    step(0)
    for (let t = 100; t <= 1000; t += 100) step(t)
    expect(el.scrollTop).toBe(10)

    // Dynamic zoom/orientation resize changes live scroll rate
    el.scrollHeight = 1700 // maxTop = 1400 -> 20 px/s
    for (let t = 1100; t <= 2000; t += 100) step(t)
    expect(el.scrollTop).toBe(30)

    // Shrinking chart to fit one screen (maxTop === 0) pauses cleanly instead of spinning RAF
    el.scrollTop = 0
    el.scrollHeight = el.clientHeight
    step(2200)
    expect(scroller.running).toBe(false)
    expect(frames.size).toBe(0)
    scroller.dispose()
  })
})

describe('WakeLockController (PERF-06)', () => {
  it('acquires, reacquires on visibility return, handles late-resolve race, and reports unavailable', async () => {
    const doc = new FakeDoc()
    const released: number[] = []
    let count = 0
    const makeSentinel = (): WakeLockSentinelLike & EventTarget => {
      const id = ++count
      const et = new EventTarget() as WakeLockSentinelLike & EventTarget
      et.release = () => {
        released.push(id)
        return Promise.resolve()
      }
      return et
    }

    let failNext = false
    let pendingSentinel: ReturnType<typeof deferred<WakeLockSentinelLike>> | null = null
    const wakeLock = {
      request: () => {
        if (pendingSentinel !== null) return pendingSentinel.promise
        if (failNext) return Promise.reject(new Error('Low Power Mode'))
        return Promise.resolve(makeSentinel())
      },
    }

    const ctrl = new WakeLockController({ wakeLock, doc })
    await ctrl.start()
    expect(ctrl.state).toBe('active')

    // Simulate OS releasing wake lock when tab hides, then reacquire failing -> unavailable, then succeeding
    doc.visibilityState = 'hidden'
    await ctrl.stop()
    expect(released).toEqual([1])

    // Late-resolving request after stop() releases sentinel immediately
    pendingSentinel = deferred<WakeLockSentinelLike>()
    doc.visibilityState = 'visible'
    const startP = ctrl.start()
    await ctrl.stop()
    pendingSentinel.resolve(makeSentinel())
    await startP
    expect(released).toEqual([1, 2])
    pendingSentinel = null

    // Rejection -> unavailable, then visibilitychange -> visible reacquires cleanly
    failNext = true
    await ctrl.start()
    expect(ctrl.state).toBe('unavailable')
    failNext = false
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => {
      expect(ctrl.state).toBe('active')
    })
    await ctrl.stop()

    // Unsupported environment -> unavailable immediately
    const unsupported = new WakeLockController({ wakeLock: null, doc })
    await unsupported.start()
    expect(unsupported.state).toBe('unavailable')
    await unsupported.stop()
  })
})

describe('resolvePerformanceDisplay & SemVer formatting (PERF-07, MUS-07)', () => {
  it('gates capo strictly on adapter.supportsCapo, handles mode mismatch and keyless charts without mutating source', () => {
    const source = '{title: Grace}\n{key: G}\n[G]Amazing [C]grace'
    const parsed = parseChart(source)

    expect(supportsCapoFor('guitar')).toBe(true)
    expect(supportsCapoFor('piano')).toBe(false)

    // Guitar with key override A and capo 2 -> sounding A, shapes G
    const guitarRes = resolvePerformanceDisplay({
      parsed,
      instrument: 'guitar',
      entryKeyOverride: 'A',
      entryCapoOverride: 2,
      sessionKey: undefined,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(guitarRes.capoApplicable).toBe(true)
    expect(guitarRes.effectiveCapo).toBe(2)
    expect(guitarRes.soundingSemitones).toBe(2)
    const guitarLayout = layoutChart(parsed, guitarRes.options)
    expect(guitarLayout.soundingKey?.tonic).toBe('A')
    expect(guitarLayout.shapeKey?.tonic).toBe('G')

    // Explicitly selecting Original (sessionKey: null) overrides entryKeyOverride back to G
    const resetToOriginal = resolvePerformanceDisplay({
      parsed,
      instrument: 'guitar',
      entryKeyOverride: 'A',
      entryCapoOverride: null,
      sessionKey: null,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(resetToOriginal.soundingSemitones).toBe(0)
    expect(resetToOriginal.transposeRequest).toBeNull()

    // Stepping +2 from G -> A, then persisting keyOverride: 'A' with cleared session offsets stays A
    const stepped = resolvePerformanceDisplay({
      parsed,
      instrument: 'guitar',
      entryKeyOverride: null,
      entryCapoOverride: null,
      sessionKey: undefined,
      sessionSemitones: 2,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    const rebased = resolvePerformanceDisplay({
      parsed,
      instrument: 'guitar',
      entryKeyOverride: 'A',
      entryCapoOverride: null,
      sessionKey: undefined,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(layoutChart(parsed, stepped.options).soundingKey?.tonic).toBe('A')
    expect(layoutChart(parsed, rebased.options).soundingKey?.tonic).toBe('A')

    // Piano ignores capo (supportsCapo === false)
    const pianoRes = resolvePerformanceDisplay({
      parsed,
      instrument: 'piano',
      entryKeyOverride: 'A',
      entryCapoOverride: 2,
      sessionKey: undefined,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(pianoRes.capoApplicable).toBe(false)
    expect(pianoRes.effectiveCapo).toBe(0)

    // Mode mismatch (stored minor key override against major chart) falls back cleanly to semitones
    const mismatchRes = resolvePerformanceDisplay({
      parsed,
      instrument: 'guitar',
      entryKeyOverride: 'Am',
      entryCapoOverride: null,
      sessionKey: undefined,
      sessionSemitones: 0,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(mismatchRes.modeMismatchFallback).toBe(true)
    expect(() => layoutChart(parsed, mismatchRes.options)).not.toThrow()

    // Keyless chart ignores stored keyOverride safely and supports semitone steps
    const keyless = parseChart('{title: Plain}\n[G]Hello [D]world')
    const keylessRes = resolvePerformanceDisplay({
      parsed: keyless,
      instrument: 'guitar',
      entryKeyOverride: 'A',
      entryCapoOverride: null,
      sessionKey: undefined,
      sessionSemitones: 2,
      sessionCapo: null,
      display: 'chordsAndLyrics',
    })
    expect(keylessRes.keylessIgnoredOverride).toBe(true)
    expect(() => layoutChart(keyless, keylessRes.options)).not.toThrow()

    // Transpose source rewrites copy cleanly while canonical source stays identical
    const rewritten = transposeSource(parsed, guitarRes.transposeRequest ?? { semitones: 0 })
    expect(rewritten.ok).toBe(true)
    expect(parsed.source).toBe(source)
  })

  it('formats production and preview version strings cleanly', () => {
    expect(formatAppVersion('0.1.0', '984d8ad', 'production')).toBe('v0.1.0 (984d8ad)')
    expect(formatAppVersion('0.1.0', '984d8ad', 'preview')).toBe('v0.1.0-preview.984d8ad')
  })
})

describe('SwipeHandler (PERF-04)', () => {
  it('triggers prev/next on horizontal swipes, ignores vertical swipes and disabled state', () => {
    const calls: string[] = []
    let enabled = true
    const swipe = createSwipeHandler({
      enabled: () => enabled,
      onPrevious: () => calls.push('prev'),
      onNext: () => calls.push('next'),
    })

    const touchEvent = (x: number, y: number, count = 1): TouchEvent =>
      ({
        touches: Array.from({ length: count }, () => ({ clientX: x, clientY: y })),
        changedTouches: [{ clientX: x, clientY: y }],
        target: null,
        currentTarget: null,
      }) as unknown as TouchEvent

    // Left swipe -> next
    swipe.onTouchStart(touchEvent(200, 100))
    swipe.onTouchMove(touchEvent(100, 105))
    swipe.onTouchEnd(touchEvent(90, 108))
    expect(calls).toEqual(['next'])

    // Right swipe -> prev
    swipe.onTouchStart(touchEvent(100, 100))
    swipe.onTouchEnd(touchEvent(210, 110))
    expect(calls).toEqual(['next', 'prev'])

    // Vertical scroll gesture ignored
    swipe.onTouchStart(touchEvent(100, 100))
    swipe.onTouchEnd(touchEvent(180, 260))
    expect(calls).toEqual(['next', 'prev'])

    // Disabled toggle ignored
    enabled = false
    swipe.onTouchStart(touchEvent(200, 100))
    swipe.onTouchEnd(touchEvent(80, 100))
    expect(calls).toEqual(['next', 'prev'])
  })
})

describe('PERF-08 non-disruptive SW updates, Web-Lock guard, and AccountRuntime suppression', () => {
  it('PerformingLock acquires shared lock, releases on pagehide, and reacquires on pageshow', async () => {
    const win = new EventTarget()
    const requests: string[] = []
    let heldCount = 0
    const locks = {
      async request<T>(
        name: string,
        options: { mode?: 'exclusive' | 'shared' },
        cb: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        requests.push(`${name}:${options.mode ?? 'exclusive'}`)
        heldCount += 1
        try {
          return await cb({ name })
        } finally {
          heldCount -= 1
        }
      },
    }

    const lock = new PerformingLock({ locks, win })
    await lock.acquire()
    expect(heldCount).toBe(1)

    win.dispatchEvent(new Event('pagehide'))
    await vi.waitFor(() => {
      expect(heldCount).toBe(0)
    })

    win.dispatchEvent(new Event('pageshow'))
    await vi.waitFor(() => {
      expect(heldCount).toBe(1)
    })

    await lock.release()
    await vi.waitFor(() => {
      expect(heldCount).toBe(0)
    })
    expect(requests).toEqual([`${PERFORMING_LOCK}:shared`, `${PERFORMING_LOCK}:shared`])

    // Stale grant invalidated by pagehide before grant must NOT resolve acquire() before pageshow grant.
    const pendingCallbacks: Array<() => void> = []
    const delayedLocks = {
      request<T>(
        name: string,
        _options: { mode?: 'exclusive' | 'shared' },
        cb: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        return new Promise<T>((resolve, reject) => {
          pendingCallbacks.push(() => {
            cb({ name }).then(resolve, reject)
          })
        })
      },
    }
    const win2 = new EventTarget()
    const lock2 = new PerformingLock({ locks: delayedLocks, win: win2 })
    let resolvedWith: boolean | null = null
    void lock2.acquire().then((granted) => {
      resolvedWith = granted
    })
    win2.dispatchEvent(new Event('pagehide'))
    win2.dispatchEvent(new Event('pageshow'))
    // Resolve stale first request -> must NOT mark held or resolve acquire()
    pendingCallbacks[0]?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(lock2.held).toBe(false)
    expect(resolvedWith).toBeNull()
    // Resolve replacement pageshow request -> NOW held and resolved true
    pendingCallbacks[1]?.()
    await vi.waitFor(() => {
      expect(resolvedWith).toBe(true)
    })
    expect(lock2.held).toBe(true)
    await lock2.release()

    // Rejected Web Lock must resolve false and never report held = true
    const rejectingLocks = {
      request<T>(): Promise<T> {
        return Promise.reject(new Error('SecurityError'))
      },
    }
    const lock3 = new PerformingLock({ locks: rejectingLocks, win: new EventTarget() })
    expect(await lock3.acquire()).toBe(false)
    expect(lock3.held).toBe(false)
    await lock3.release()
  })

  it('SW handleApplyUpdate rejects when shared lock is held or pending, and falls back to window messaging', async () => {
    const harness = workerHarness(BUILD_B, 'b')
    await installBuild(installOptions(harness))
    const { ctx } = harness

    // 1. Exclusive lock held by initiator does NOT block; shared pending lock DOES block
    const blocked = await handleApplyUpdate(
      { type: APPLY_UPDATE, nonce: 'n1', buildId: ctx.buildId },
      'win-1',
      ctx,
      {
        queryLocks: () =>
          Promise.resolve({
            held: [{ name: PERFORMING_LOCK, mode: 'exclusive' }],
            pending: [{ name: PERFORMING_LOCK, mode: 'shared' }],
          }),
        activateWaiting: () => Promise.resolve(),
      },
    )
    expect(blocked.activate).toBe(false)
    expect(blocked.reply.reason).toBe('performing')

    // 2. Exclusive lock only -> allowed
    const allowed = await handleApplyUpdate(
      { type: APPLY_UPDATE, nonce: 'n2', buildId: ctx.buildId },
      'win-1',
      ctx,
      {
        queryLocks: () =>
          Promise.resolve({ held: [{ name: PERFORMING_LOCK, mode: 'exclusive' }], pending: [] }),
        activateWaiting: () => Promise.resolve(),
      },
    )
    expect(allowed.activate).toBe(true)
    expect(allowed.reply.ok).toBe(true)

    // 3. Fallback window messaging excludes sourceId and blocks when another window answers performing: true
    const fallbackBlocked = await handleApplyUpdate(
      { type: APPLY_UPDATE, nonce: 'n3', buildId: ctx.buildId },
      'win-1',
      ctx,
      {
        queryLocks: null,
        matchWindows: () =>
          Promise.resolve([
            {
              id: 'win-1',
              url: `${ctx.origin}/library`,
              postMessage: () => {
                throw new Error('should not query initiating window')
              },
            },
            {
              id: 'win-2',
              url: `${ctx.origin}/library`,
              postMessage: (msg: unknown, transfer?: Transferable[]) => {
                const req = parseCheckPerforming(msg)
                const port = transfer?.[0] as MessagePort | undefined
                if (req !== null && port !== undefined) {
                  port.postMessage(performingStatusMessage(req.nonce, true))
                }
              },
            },
          ]),
        activateWaiting: () => Promise.resolve(),
      },
    )
    expect(fallbackBlocked.activate).toBe(false)
    expect(fallbackBlocked.reply.reason).toBe('performing')
  })

  it('applyWaitingUpdate blocks on dirty forms, unrestored recoveries, and performing tabs, and holds editors inert', async () => {
    const inertStates: boolean[] = []
    let editorUnsaved = false
    const fakeEditor: OpenEditor = {
      flush: () => Promise.resolve(!editorUnsaved),
      hasUnsaved: () => editorUnsaved,
      risk: () => (editorUnsaved ? 'changes' : null),
      title: () => 'Test',
      exportCopy: () => Promise.resolve(true),
      setInert: (v) => {
        inertStates.push(v)
      },
      generation: () => 1,
      stored: () => Promise.resolve(true),
    }
    const unregisterEditor = registerEditor(fakeEditor)

    const container = Object.assign(new EventTarget(), {
      controller: null as ServiceWorker | null,
    }) as unknown as ServiceWorkerContainer
    const waitingWorker = {
      postMessage: (msg: { nonce: string }, transfer: MessagePort[]) => {
        transfer[0]?.postMessage({ type: UPDATE_APPLIED, nonce: msg.nonce, ok: true })
        ;(container as unknown as { controller: unknown }).controller = waitingWorker
        queueMicrotask(() => container.dispatchEvent(new Event('controllerchange')))
      },
    } as unknown as ServiceWorker

    let reloaded = false
    const baseDeps = {
      container,
      waiting: () => ({ worker: waitingWorker, buildId: '20260101000001-bbbbbbbb' }),
      isPerformanceRoute: () => false,
      reload: () => {
        reloaded = true
      },
      locks: null,
    }

    // 1. Dirty form blocks Refresh
    let formDirty = true
    const unregisterForm = registerDirtyForm(() => formDirty)
    expect(await applyWaitingUpdate(baseDeps)).toEqual({ kind: 'unsaved' })
    expect(reloaded).toBe(false)
    formDirty = false
    unregisterForm()

    // 2. In-memory recovery blocks Refresh (AM2 / Astra)
    keep({
      owner: { userId: 'u1', libraryId: 'l1' },
      songId: 's1',
      title: 'Draft',
      arrangementId: null,
      baseRev: null,
      baseText: null,
      text: 'unsaved',
    })
    expect(await applyWaitingUpdate(baseDeps)).toEqual({ kind: 'unsaved' })
    resetUnsaved()
    registerEditor(fakeEditor)

    // 3. Shared performing lock held -> refuses as 'performing' and releases inert hold
    const busyLocks = {
      request: <T>(
        _name: string,
        _opts: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
        cb: (lock: unknown) => Promise<T>,
      ) => cb(null),
      query: () => Promise.resolve({ held: [{ name: PERFORMING_LOCK, mode: 'shared' }] }),
    }
    expect(await applyWaitingUpdate({ ...baseDeps, locks: busyLocks })).toEqual({
      kind: 'performing',
    })
    expect(inertStates).toEqual([true, false])

    // 4. Clean state reloads once controller switches
    editorUnsaved = false
    expect(await applyWaitingUpdate(baseDeps)).toEqual({ kind: 'reloading' })
    expect(reloaded).toBe(true)
    unregisterEditor()
  })

  it('ShellTracker exposes updateReady and clears it when waiting worker becomes redundant', async () => {
    const active = Object.assign(new EventTarget(), {
      state: 'activated',
      postMessage: (msg: { nonce: string; type: string }, transfer: MessagePort[]) => {
        if (msg.type === CHECK_PRECACHE) {
          transfer[0]?.postMessage({
            type: PRECACHE_STATUS,
            nonce: msg.nonce,
            buildId: '20260101000000-aaaaaaaa',
            total: 10,
            missing: 0,
          })
        }
      },
    }) as unknown as ServiceWorker
    const waiting = Object.assign(new EventTarget(), {
      state: 'installed',
      postMessage: (msg: { nonce: string; type: string }, transfer: MessagePort[]) => {
        if (msg.type === CHECK_PRECACHE) {
          transfer[0]?.postMessage({
            type: PRECACHE_STATUS,
            nonce: msg.nonce,
            buildId: '20260101000001-bbbbbbbb',
            total: 10,
            missing: 0,
          })
        }
      },
    }) as unknown as ServiceWorker
    const reg = Object.assign(new EventTarget(), {
      active,
      waiting,
      installing: null,
    }) as unknown as ServiceWorkerRegistration
    const container = Object.assign(new EventTarget(), {
      controller: active,
    }) as unknown as ServiceWorkerContainer

    const tracker = new ShellTracker({
      container,
      enabled: true,
      buildId: '20260101000000-aaaaaaaa',
      register: () => Promise.resolve(reg),
    })
    await tracker.start()
    expect(tracker.state).toBe('verified')
    expect(tracker.updateReady).toBe(true)
    expect(tracker.waitingBuildId).toBe('20260101000001-bbbbbbbb')

    // Waiting worker becoming redundant clears updateReady
    ;(reg as unknown as { waiting: ServiceWorker | null }).waiting = null
    ;(waiting as unknown as { state: ServiceWorkerState }).state = 'redundant'
    waiting.dispatchEvent(new Event('statechange'))
    await vi.waitFor(() => {
      expect(tracker.updateReady).toBe(false)
    })
    tracker.stop()
  })

  it('AccountRuntime suppresses launch & automatic API calls while performanceActive is true (PERF-08, AM5)', async () => {
    const idb = freshIndexedDb()
    const registry = createDeviceRegistry(idb.deps)
    await registry.open()
    const api = fakeApi()

    const state: AccountState = {
      profile: null,
      session: 'unknown',
      bootstrap: 'idle',
      progress: null,
      mismatch: null,
      counts: null,
      outbox: 0,
      library: 'unknown',
      libraryStorage: null,
    }
    const runtime = new AccountRuntime({
      state,
      registry,
      indexedDb: idb.deps,
      http: api.http,
      label: 'Mac',
      online: () => true,
      navigate: () => undefined,
      initialPerformance: true,
    })

    await runtime.run('launch')
    await runtime.run('online')
    await runtime.run('visible')
    expect(api.requests).toEqual([])

    // Leaving performance resumes the deferred check
    runtime.setPerformanceActive(false)
    await vi.waitFor(() => {
      expect(api.requests.length).toBeGreaterThan(0)
    })
    runtime.stop()
    registry.dispose()
  })
})
