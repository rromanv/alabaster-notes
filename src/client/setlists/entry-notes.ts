import { shallowReactive } from 'vue'

import type { EntryNotesResult, EntryNotesVersion } from '@/db/library/setlist-operations'
import type { StaleReason, WriteFailure, WriteResult } from '@/db/library/writes'

type Save = (base: EntryNotesVersion, text: string) => Promise<WriteResult<EntryNotesResult>>
type Failure = Exclude<WriteFailure, 'stale'> | StaleReason

/** One instance per entry in an open setlist. Never use a live refresh as an edit baseline. */
export function createEntryNotes(initial: EntryNotesVersion, save: Save) {
  const state = shallowReactive({
    text: initial.notes ?? '',
    focusRequest: 0,
    stored: initial,
    dirty: false,
    saving: false,
    saved: false,
    conflict: false,
    failure: null as Failure | null,
  })
  let base = initial
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let retriedClosure = false
  let ownWrites: { from: number; to: number } | null = null
  let tail = Promise.resolve()

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const pending = tail.then(work)
    tail = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }

  function acceptStored(saved = false): void {
    clearTimeout(timer)
    base = state.stored
    if (!saved) state.text = base.notes ?? ''
    state.dirty = false
    state.conflict = false
    state.failure = null
    state.saved = saved
  }

  function reconcile(): void {
    if (!state.dirty || state.stored.notes === (state.text.trim() || null)) {
      acceptStored(state.dirty)
      return
    }
    state.conflict ||= state.stored.notes !== base.notes
    if (state.conflict) clearTimeout(timer)
  }

  function observe(next: EntryNotesVersion): void {
    if (next.rev < state.stored.rev || disposed) return
    if (next.rev === state.stored.rev && next.notes === state.stored.notes) return
    state.stored = next
    // A liveQuery echo can race ahead of the transaction's promise. Only its receipt
    // tells us whether to advance the base for text typed during that transaction.
    if (!state.saving) reconcile()
  }

  function edit(text: string): void {
    if (disposed || text === state.text) return
    clearTimeout(timer)
    if (!state.dirty) base = state.stored
    state.text = text
    state.dirty = true
    state.saved = false
    state.failure = null
    retriedClosure = false
    generation++
    if (state.saving) return
    if ((text.trim() || null) === state.stored.notes) {
      state.dirty = false
      state.conflict = false
    } else if (!state.conflict) {
      timer = setTimeout(() => void flush(), 500)
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer)
    return serialize(async () => {
      while (state.dirty && !state.conflict && !state.failure) {
        if (disposed) return
        const submitted = generation
        const text = state.text
        state.saving = true
        let result: WriteResult<EntryNotesResult>
        try {
          result = await save(base, text)
        } catch {
          result = { kind: 'failed' }
        }
        state.saving = false
        if (result.kind !== 'ok') {
          state.failure = result.kind === 'stale' ? result.reason : result.kind
          if (state.stored.notes !== base.notes) reconcile()
          return
        }
        const { version, writtenFrom } = result.value
        if (writtenFrom !== null) {
          const from = ownWrites?.to === writtenFrom ? ownWrites.from : writtenFrom
          ownWrites = { from, to: version.rev }
        }
        if (version.rev >= state.stored.rev) state.stored = version
        const committed = version.notes === (text.trim() || null)
        if (committed) base = version
        else state.conflict = true
        if (committed && submitted === generation && version.notes === state.stored.notes) {
          acceptStored(true)
        } else {
          reconcile()
        }
      }
    })
  }

  function retry(): Promise<void> {
    if (retryable()) state.failure = null
    return flush()
  }

  function retryable(): boolean {
    return (
      !state.conflict &&
      (state.failure === 'closed' || state.failure === 'failed' || state.failure === 'storage-full')
    )
  }

  return {
    state,
    focus() {
      state.focusRequest++
    },
    edit,
    observe,
    flush,
    retry,
    retryable,
    retryClosed() {
      if (!retriedClosure && state.failure === 'closed') {
        retriedClosure = true
        void retry()
      }
    },
    replace(shown: EntryNotesVersion) {
      if (!state.conflict || state.stored !== shown) return
      base = shown
      state.conflict = false
      state.failure = null
      return flush()
    },
    discard() {
      if (!state.saving) acceptStored()
    },
    update(rev: number, write: (expected: number) => Promise<WriteResult<void>>) {
      return serialize(async (): Promise<WriteResult<void>> => {
        if (disposed) return { kind: 'changed' }
        // Only skip revisions known to have changed notes and nothing else in this view.
        const expected =
          ownWrites && rev >= ownWrites.from && rev < ownWrites.to ? ownWrites.to : rev
        return write(expected)
      })
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
    },
  }
}

export type EntryNotes = ReturnType<typeof createEntryNotes>
