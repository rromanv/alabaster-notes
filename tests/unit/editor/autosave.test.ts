import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChartTarget, SavedChart } from '@/db/library/operations'
import type { WriteResult } from '@/db/library/writes'
import {
  Autosave,
  CLOSED_NOTICE_MS,
  DEBOUNCE_MS,
  FLUSH_WAIT_MS,
  MAX_WAIT_MS,
  type AutosaveDeps,
  type AutosaveState,
} from '@/editor/autosave'

/** Autosave (B3 PLAN.md §9.2): timings, single flight, failures, and truthful states. */
type Result = WriteResult<SavedChart>

interface Harness {
  autosave: Autosave
  states: AutosaveState['kind'][]
  saves: { text: string; target: ChartTarget }[]
  results: Result[]
  open: { value: boolean }
  reopen: () => void
  hold: () => () => void
}

const TARGET: ChartTarget = { kind: 'arrangement', id: 'a1', rev: 3 }

function harness(
  savedText: string | null = 'start',
  target: ChartTarget = TARGET,
  extra: Pick<AutosaveDeps, 'reread'> = {},
): Harness {
  const states: AutosaveState['kind'][] = []
  const saves: { text: string; target: ChartTarget }[] = []
  const results: Result[] = []
  const open = { value: true }
  const listeners = new Set<() => void>()
  let gate: Promise<void> | null = null
  const autosave = new Autosave(
    {
      async save(text, at) {
        saves.push({ text, target: at })
        if (gate !== null) await gate
        const next = results.shift()
        if (next !== undefined) return next
        const rev = at.kind === 'arrangement' ? at.rev + 1 : 1
        return {
          kind: 'ok',
          value: { arrangementId: at.kind === 'arrangement' ? at.id : 'new', rev },
        }
      },
      isOpen: () => open.value,
      onOpen(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      timers: {
        set: (run, ms) => setTimeout(run, ms),
        clear: (handle) => {
          clearTimeout(handle as ReturnType<typeof setTimeout>)
        },
      },
      onState: (state) => states.push(state.kind),
      ...extra,
    },
    { target, savedText, cleanText: savedText ?? '{title: x}\n' },
  )
  return {
    autosave,
    states,
    saves,
    results,
    open,
    reopen: () => {
      open.value = true
      for (const listener of [...listeners]) listener()
    },
    hold: () => {
      let release: () => void = () => undefined
      gate = new Promise((resolve) => {
        release = () => {
          gate = null
          resolve()
        }
      })
      return release
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Autosave', () => {
  it('says nothing until the first change, then saves 800 ms after the last one', async () => {
    const { autosave, states, saves } = harness()
    expect(autosave.state.kind).toBe('idle')
    autosave.edit('start a')
    expect(states).toEqual(['unsaved'])
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1)
    autosave.edit('start ab')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1)
    expect(saves).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(saves.map((save) => save.text)).toEqual(['start ab'])
    expect(autosave.state.kind).toBe('saved')
  })

  it('saves at least every 5 s while typing continues', async () => {
    const { autosave, saves } = harness()
    for (let at = 0; at < MAX_WAIT_MS + 100; at += 500) {
      autosave.edit(`start ${at}`)
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(saves.length).toBeGreaterThanOrEqual(1)
  })

  it('runs one save at a time and saves the latest text after it', async () => {
    const { autosave, saves, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    autosave.edit('start 12')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves).toHaveLength(1)
    expect(autosave.state.kind).toBe('saving')
    release()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves.map((save) => save.text)).toEqual(['start 1', 'start 12'])
    // The second save uses the revision the first one returned.
    expect(saves[1]?.target).toEqual({ kind: 'arrangement', id: 'a1', rev: 4 })
    expect(autosave.state.kind).toBe('saved')
  })

  it('is "saved" only once a write returned ok for the text on screen', async () => {
    const { autosave, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    autosave.edit('start 12')
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(autosave.state.kind).toBe('unsaved')
  })

  it('retries a failed write after 2, 5 and 15 seconds, then waits', async () => {
    const { autosave, saves, results } = harness()
    results.push({ kind: 'failed' }, { kind: 'failed' }, { kind: 'failed' }, { kind: 'failed' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.state).toEqual({ kind: 'failed', reason: 'failed' })
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(saves).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(saves).toHaveLength(4)
    // Try Again saves now.
    autosave.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(autosave.state.kind).toBe('saved')
  })

  it('never retries storage-full or a chart that is too long by itself', async () => {
    const { autosave, saves, results } = harness()
    results.push({ kind: 'storage-full' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 60_000)
    expect(saves).toHaveLength(1)
    expect(autosave.state).toEqual({ kind: 'failed', reason: 'storage-full' })
  })

  it('waits for a closed songbook and saves when it opens', async () => {
    const { autosave, saves, results, reopen } = harness()
    results.push({ kind: 'stale', reason: 'closed' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.state.kind).toBe('unsaved')
    reopen()
    await vi.advanceTimersByTimeAsync(0)
    expect(saves).toHaveLength(2)
    expect(autosave.state.kind).toBe('saved')
  })

  it('tells the musician when a closed songbook stays closed', async () => {
    const { autosave, results } = harness()
    results.push({ kind: 'stale', reason: 'closed' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + CLOSED_NOTICE_MS)
    expect(autosave.state).toEqual({ kind: 'failed', reason: 'failed' })
  })

  it('stops for good when another account is active', async () => {
    const { autosave, saves, results } = harness()
    results.push({ kind: 'stale', reason: 'switched' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.state.kind).toBe('switched')
    autosave.edit('start 12')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(saves).toHaveLength(1)
    expect(await autosave.flush()).toBe(false)
  })

  it('pauses on another window’s chart and saves nothing until a new baseline', async () => {
    const { autosave, saves, results } = harness()
    results.push({ kind: 'changed' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.state.kind).toBe('changed')
    autosave.edit('start 12')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(saves).toHaveLength(1)
    autosave.rebase(
      {
        target: { kind: 'arrangement', id: 'a2', rev: 1 },
        savedText: 'start 12',
        cleanText: 'start 12',
      },
      'start 12',
    )
    expect(autosave.state.kind).toBe('saved')
    expect(autosave.hasUnsaved).toBe(false)
  })

  it('flush() resolves true only once the latest text is committed (§18 AM2)', async () => {
    const { autosave, results, open } = harness()
    autosave.edit('start 1')
    expect(await autosave.flush()).toBe(true)
    results.push({ kind: 'failed' })
    autosave.edit('start 12')
    expect(await autosave.flush()).toBe(false)
    open.value = false
    autosave.edit('start 123')
    const flushed = autosave.flush()
    await vi.advanceTimersByTimeAsync(FLUSH_WAIT_MS)
    expect(await flushed).toBe(false)
  })

  it('recognises its own writes, a rename elsewhere, and another window’s chart', async () => {
    const { autosave, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    // The live read can arrive before the save's promise.
    expect(autosave.classify({ id: 'a1', localRev: 4, source: 'start 1' })).toBe('own')
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(autosave.classify({ id: 'a1', localRev: 4, source: 'start 1' })).toBe('own')
    expect(autosave.classify({ id: 'a1', localRev: 3, source: 'start' })).toBe('older')
    expect(autosave.classify({ id: 'a1', localRev: 5, source: 'start 1' })).toBe('same')
    autosave.advance('a1', 5)
    expect(autosave.target).toEqual({ kind: 'arrangement', id: 'a1', rev: 5 })
    expect(autosave.classify({ id: 'a1', localRev: 6, source: 'theirs' })).toBe('other')
  })

  it('writes a song’s first chart, then the arrangement it created', async () => {
    const { autosave, saves } = harness(null, { kind: 'first', name: 'Original' })
    autosave.edit('{title: x}\n[G]a')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves[0]?.target).toEqual({ kind: 'first', name: 'Original' })
    autosave.edit('{title: x}\n[G]ab')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves[1]?.target).toEqual({ kind: 'arrangement', id: 'new', rev: 1 })
  })

  it('treats a return to the saved text as nothing to save', async () => {
    const { autosave, saves } = harness()
    autosave.edit('start x')
    autosave.edit('start')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(saves).toEqual([])
    expect(autosave.state.kind).toBe('idle')
  })
  it('ignores a write that finishes after a new baseline, and flushes from that one (Neon R1, R2)', async () => {
    const { autosave, saves, results, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves).toHaveLength(1)
    // Save as New Arrangement while the write is out: a new chart, so only the epoch tells the
    // late `changed` for the old one apart (Opus R2).
    results.push({ kind: 'changed' })
    autosave.rebase(
      {
        target: { kind: 'arrangement', id: 'a2', rev: 1 },
        savedText: 'start 1',
        cleanText: 'start 1',
      },
      'start 1 more',
    )
    const flushed = autosave.flush()
    release()
    // The old write's refusal says nothing about the new chart's save.
    await expect(flushed).resolves.toBe(true)
    expect(autosave.paused).toBe(false)
    expect(saves.at(-1)).toEqual({
      text: 'start 1 more',
      target: { kind: 'arrangement', id: 'a2', rev: 1 },
    })
    expect(autosave.state.kind).toBe('saved')
  })

  it('counts a write in flight as pending, even for text that matches the baseline', async () => {
    const { autosave, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    autosave.edit('start')
    expect(autosave.hasUnsaved).toBe(false)
    expect(autosave.pending).toBe(true)
    release()
    await vi.advanceTimersByTimeAsync(0)
    // The write moved the baseline to "start 1", so "start" is unsaved again and is written.
    expect(autosave.pending).toBe(true)
    await expect(autosave.flush()).resolves.toBe(true)
    expect(autosave.pending).toBe(false)
  })

  it('flush() drains text typed while a write ran (Sol R1)', async () => {
    const { autosave, saves, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    const flushed = autosave.flush()
    await vi.advanceTimersByTimeAsync(0)
    autosave.edit('start 12')
    release()
    await expect(flushed).resolves.toBe(true)
    expect(saves.map((save) => save.text)).toEqual(['start 1', 'start 12'])
    expect(autosave.hasUnsaved).toBe(false)
  })

  it('flush() resolves false when the draining write fails', async () => {
    const { autosave, results } = harness()
    results.push({ kind: 'failed' })
    autosave.edit('start 1')
    await expect(autosave.flush()).resolves.toBe(false)
  })

  it('hold() waits for the write already out, then writes nothing until resume()', async () => {
    const { autosave, saves, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    let held = false
    const holding = autosave.hold().then(() => {
      held = true
    })
    autosave.edit('start 12')
    await vi.advanceTimersByTimeAsync(0)
    expect(held).toBe(false)
    release()
    await holding
    autosave.edit('start 123')
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS * 2)
    expect(saves.map((save) => save.text)).toEqual(['start 1'])
    autosave.resume()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves.map((save) => save.text)).toEqual(['start 1', 'start 123'])
  })
  it('goes again on the new revision when a rename was read while its write was out (§18 AM9)', async () => {
    const { autosave, saves, results, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    const flushed = autosave.flush()
    await vi.advanceTimersByTimeAsync(0)
    // The rename's live read arrives first and moves the baseline; the write then meets it.
    autosave.advance('a1', 4)
    results.push({ kind: 'changed' })
    release()
    await expect(flushed).resolves.toBe(true)
    expect(autosave.paused).toBe(false)
    expect(saves.map((save) => save.target)).toEqual([
      { kind: 'arrangement', id: 'a1', rev: 3 },
      { kind: 'arrangement', id: 'a1', rev: 4 },
    ])
    expect(autosave.state.kind).toBe('saved')
  })
  it('flush() waits for a write the timer started, then saves what was typed meanwhile (Opus R2)', async () => {
    const { autosave, saves, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves).toHaveLength(1)
    const flushed = autosave.flush()
    autosave.edit('start 12')
    release()
    await expect(flushed).resolves.toBe(true)
    expect(saves.map((save) => save.text)).toEqual(['start 1', 'start 12'])
  })

  it('reads the chart again after a refusal and goes on when only its name changed (§18 AM9)', async () => {
    const stored = { localRev: 4, source: 'start' }
    const { autosave, saves, results } = harness('start', TARGET, {
      reread: () => Promise.resolve(stored),
    })
    results.push({ kind: 'changed' })
    autosave.edit('start 1')
    await expect(autosave.flush()).resolves.toBe(true)
    expect(saves.map((save) => save.target)).toEqual([
      { kind: 'arrangement', id: 'a1', rev: 3 },
      { kind: 'arrangement', id: 'a1', rev: 4 },
    ])
    // The chart itself changed: the refusal stands.
    const other = harness('start', TARGET, {
      reread: () => Promise.resolve({ localRev: 4, source: 'theirs' }),
    })
    other.results.push({ kind: 'changed' })
    other.autosave.edit('start 1')
    await expect(other.autosave.flush()).resolves.toBe(false)
    expect(other.autosave.paused).toBe(true)
  })

  it('a refusal nothing explained yet resumes once a read shows only a rename', async () => {
    const { autosave, saves, results } = harness()
    results.push({ kind: 'changed' })
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.paused).toBe(true)
    autosave.advance('a1', 5)
    expect(autosave.paused).toBe(false)
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(saves.at(-1)?.target).toEqual({ kind: 'arrangement', id: 'a1', rev: 5 })
    expect(autosave.state.kind).toBe('saved')
    // A pause the editor asked for (a conflict) stays until the musician chooses.
    const held = harness()
    held.results.push({ kind: 'changed' })
    held.autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    held.autosave.pause()
    held.autosave.advance('a1', 5)
    expect(held.autosave.paused).toBe(true)
  })

  it('reads its own write as its own, even with a rename on top (Opus R2)', async () => {
    const { autosave, hold } = harness()
    const release = hold()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.classify({ id: 'a1', localRev: 5, source: 'start 1' })).toBe('own')
    expect(autosave.classify({ id: 'a1', localRev: 5, source: 'theirs' })).toBe('other')
    release()
  })
  it('says Unsaved, never Saved, for text typed while held (Sol R4)', async () => {
    const { autosave } = harness()
    autosave.edit('start 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.state.kind).toBe('saved')
    await autosave.hold()
    autosave.edit('start 12')
    expect(autosave.state.kind).toBe('unsaved')
    autosave.edit('start 1')
    expect(autosave.state.kind).toBe('saved')
    // A write that lands during a hold leaves an honest status, not "Saving…".
    const other = harness()
    const release = other.hold()
    other.autosave.edit('x 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const holding = other.autosave.hold()
    other.autosave.edit('x 12')
    release()
    await holding
    expect(other.autosave.state.kind).toBe('unsaved')
    expect(other.saves).toHaveLength(1)
  })

  it('timed-out flush still saves on reconnect and shows failure after 15 s (Astra R13)', async () => {
    const { autosave, open, saves, reopen } = harness()
    autosave.edit('my verse')
    open.value = false
    const flushed = autosave.flush()
    await vi.advanceTimersByTimeAsync(FLUSH_WAIT_MS)
    expect(await flushed).toBe(false)
    // Still unsaved while storage stays closed; after 15 s total it tells the musician.
    await vi.advanceTimersByTimeAsync(CLOSED_NOTICE_MS - FLUSH_WAIT_MS)
    expect(autosave.state).toEqual({ kind: 'failed', reason: 'failed' })
    reopen()
    await vi.advanceTimersByTimeAsync(0)
    expect(saves.map((entry) => entry.text)).toEqual(['my verse'])
    expect(autosave.state.kind).toBe('saved')
  })

  it('manual retry cancels any earlier retry timer, including after storage-full (Astra R13)', async () => {
    const { autosave, results, saves, hold } = harness()
    results.push({ kind: 'failed' }, { kind: 'storage-full' })
    autosave.edit('my verse')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(autosave.state).toEqual({ kind: 'failed', reason: 'failed' })
    // Hold the manual retry past the 2 s timer from the previous failure: if retry() did not
    // cancel it, that timer would queue a third write behind the manual attempt.
    const release = hold()
    autosave.retry()
    await vi.advanceTimersByTimeAsync(5000)
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(autosave.state).toEqual({ kind: 'failed', reason: 'storage-full' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(saves).toHaveLength(2)

    // Editing while a retry timer is pending and hitting storage-full also cancels that timer.
    const edited = harness()
    edited.results.push({ kind: 'failed' }, { kind: 'storage-full' })
    edited.autosave.edit('first')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    edited.autosave.edit('second')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(edited.autosave.state).toEqual({ kind: 'failed', reason: 'storage-full' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(edited.saves).toHaveLength(2)

    // A slow manual flush that returns storage-full also cancels an earlier retry timer (Astra, Neon R14).
    const flushed = harness()
    flushed.results.push({ kind: 'failed' }, { kind: 'storage-full' })
    flushed.autosave.edit('verse')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const releaseFlush = flushed.hold()
    const waiting = flushed.autosave.flush()
    await vi.advanceTimersByTimeAsync(3000)
    releaseFlush()
    await waiting
    await vi.advanceTimersByTimeAsync(60_000)
    expect(flushed.saves).toHaveLength(2)

    // Synchronous storage-full right as storage reopens during flush() must not write twice (Neon R14).
    const syncFail = harness()
    syncFail.results.push({ kind: 'storage-full' })
    syncFail.open.value = false
    syncFail.autosave.edit('verse')
    const waitReopen = syncFail.autosave.flush()
    syncFail.reopen()
    expect(await waitReopen).toBe(false)
    expect(syncFail.saves).toHaveLength(1)
  })
})
