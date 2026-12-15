import { afterEach, describe, expect, it, vi } from 'vitest'

import type { EntryNotesVersion } from '@/db/library/setlist-operations'
import { createEntryNotes } from '@/setlists/entry-notes'

import { deferred } from '../../support/idb'

const initial = { rev: 1, notes: 'Original' }
function receipt(notes: string, writtenFrom = 1) {
  return { kind: 'ok', value: { writtenFrom, version: { notes, rev: writtenFrom + 1 } } } as const
}

afterEach(() => {
  vi.useRealTimers()
})

describe('entry notes', () => {
  it('keeps the raw separator across a metadata-only observation', () => {
    const cue = createEntryNotes(initial, () => Promise.resolve({ kind: 'failed' }))
    cue.edit('Original ')
    cue.observe({ ...initial, rev: 2 })
    expect(cue.state.text).toBe('Original ')
    expect(cue.state.dirty).toBe(false)
  })

  it.each(['Original', 'Original '])('keeps %j after a failed write', async (text) => {
    const delay = deferred<{ kind: 'failed' }>()
    const cue = createEntryNotes(initial, () => delay.promise)
    cue.edit('Temporary')
    const pending = cue.flush()
    await Promise.resolve()
    expect(cue.state.saving).toBe(true)
    cue.edit(text)
    delay.resolve({ kind: 'failed' })
    await pending
    expect(cue.state).toMatchObject({
      dirty: false,
      failure: null,
      saved: false,
      text,
    })
  })

  it('keeps separators on cancelled composition unless the saved notes changed', () => {
    const cue = createEntryNotes(initial, () => Promise.resolve({ kind: 'failed' }))
    cue.edit('Original ')
    cue.beginComposition()
    cue.edit('Original candidate')
    cue.observe({ rev: 2, notes: 'Original' })
    cue.endComposition('Original ')
    expect(cue.state).toMatchObject({ dirty: false, saved: false, text: 'Original ' })
    cue.beginComposition()
    cue.observe({ rev: 3, notes: 'Updated elsewhere' })
    cue.endComposition('Original ')
    expect(cue.state).toMatchObject({ dirty: false, saved: false, text: 'Updated elsewhere' })
  })

  it.each(['More typing', 'Original'])(
    'drains edits made during a late save: %s',
    async (latest) => {
      vi.useFakeTimers()
      const delay = deferred<undefined>()
      const save = vi.fn(async (base: EntryNotesVersion, text: string) => {
        await delay.promise
        return receipt(text, base.rev)
      })
      const cue = createEntryNotes(initial, save)
      cue.edit('Early')
      await vi.advanceTimersByTimeAsync(350)
      cue.edit('Submitted')
      await vi.advanceTimersByTimeAsync(499)
      expect(save).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(save).toHaveBeenCalledExactlyOnceWith(initial, 'Submitted')
      cue.edit(latest)
      cue.observe({ rev: 2, notes: 'Submitted' })
      expect(cue.state).toMatchObject({ text: latest, dirty: true, saving: true, saved: false })
      const leaving = cue.flush()
      delay.resolve(undefined)
      await leaving
      expect(save).toHaveBeenCalledTimes(2)
      expect(save).toHaveBeenLastCalledWith({ rev: 2, notes: 'Submitted' }, latest)
      cue.observe({ rev: 2, notes: 'Submitted' })
      expect(cue.state).toMatchObject({ text: latest, dirty: false, saving: false, saved: true })
    },
  )

  it('retains both values on a concurrent change, including a stale explicit resolution', async () => {
    const save = vi.fn(() =>
      Promise.resolve({
        kind: 'ok',
        value: {
          version: { rev: 3, notes: 'Changed again' },
          writtenFrom: null,
        },
      } as const),
    )
    const cue = createEntryNotes(initial, save)
    cue.edit('Local text')
    const other = { rev: 2, notes: null }
    cue.observe(other)
    await cue.flush()
    expect(save).not.toHaveBeenCalled()
    expect(cue.state).toMatchObject({ text: 'Local text', conflict: true, stored: other })
    await cue.replace(other)
    expect(cue.state).toMatchObject({
      text: 'Local text',
      conflict: true,
      stored: { notes: 'Changed again' },
    })
    await cue.replace(other)
    expect(save).toHaveBeenCalledTimes(1)
    cue.discard()
    expect(cue.state).toMatchObject({ dirty: false, text: 'Changed again', conflict: false })
  })

  it('serializes override edits and advances only uninterrupted local notes revisions', async () => {
    const delay = deferred<undefined>()
    const save = vi.fn(async (base: EntryNotesVersion, text: string) => {
      await delay.promise
      return receipt(text, base.rev)
    })
    const write = vi.fn(() => Promise.resolve({ kind: 'ok', value: undefined } as const))
    const cue = createEntryNotes(initial, save)
    cue.edit('New')
    const saving = cue.flush()
    const override = cue.update(1, write)
    await Promise.resolve()
    expect(write).not.toHaveBeenCalled()
    delay.resolve(undefined)
    await Promise.all([saving, override])
    expect(write).toHaveBeenCalledWith(2)
    cue.observe({ rev: 3, notes: 'New' })
    cue.edit('Next')
    await cue.flush()
    await cue.update(1, write)
    expect(write).toHaveBeenLastCalledWith(1)
    await cue.update(3, write)
    expect(write).toHaveBeenLastCalledWith(4)
  })

  it('keeps a failed draft isolated and revokes queued saves on disposal', async () => {
    vi.useFakeTimers()
    const fail = vi.fn(() => Promise.resolve({ kind: 'storage-full' } as const))
    const first = createEntryNotes(initial, fail)
    const other = createEntryNotes(initial, fail)
    first.edit('Uncommitted')
    await first.flush()
    await first.flush()
    expect(first.state).toMatchObject({ dirty: true, saved: false, text: 'Uncommitted' })
    expect(other.state).toMatchObject({ dirty: false, text: 'Original' })
    expect(fail).toHaveBeenCalledTimes(1)
    await first.retry()
    expect(fail).toHaveBeenCalledTimes(2)
    first.edit('Cancelled')
    first.dispose()
    await vi.advanceTimersByTimeAsync(600)
    expect(fail).toHaveBeenCalledTimes(2)
  })
})
