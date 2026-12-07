import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChartTarget, SavedChart } from '@/db/library/operations'
import type { WriteResult } from '@/db/library/writes'
import {
  Autosave,
  CLOSED_NOTICE_MS,
  DEBOUNCE_MS,
  FLUSH_WAIT_MS,
  MAX_WAIT_MS,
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

function harness(savedText: string | null = 'start', target: ChartTarget = TARGET): Harness {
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
})
