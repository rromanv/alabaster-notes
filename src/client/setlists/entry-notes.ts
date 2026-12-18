import { shallowReactive, shallowRef } from 'vue'

import { localRevOf } from '@/db/library/records'
import type { EntryNotesResult, EntryNotesVersion } from '@/db/library/setlist-operations'
import type { StaleReason, WriteFailure, WriteResult } from '@/db/library/writes'
import type { SetlistEntryRecord } from '@/db/records'

type Save = (base: EntryNotesVersion, text: string) => Promise<WriteResult<EntryNotesResult>>
type Failure = Exclude<WriteFailure, 'stale'> | StaleReason

/** One instance per entry in an open setlist. Never use a live refresh as an edit baseline. */
export function createEntryNotes(initial: EntryNotesVersion, save: Save) {
  const state = shallowReactive({
    text: initial.notes ?? '',
    focusRequest: 0,
    stored: initial,
    dirty: false,
    composing: false,
    saving: false,
    saved: false,
    conflict: false,
    failure: null as Failure | null,
  })
  const base = shallowRef(initial)
  let generation = 0
  let composition: { text: string; dirty: boolean } | null = null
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
    base.value = state.stored
    // A revert or cancelled composition may still have a separator at the caret.
    if ((state.text.trim() || null) !== base.value.notes) state.text = base.value.notes ?? ''
    state.dirty = false
    state.conflict = false
    state.failure = null
    state.saved = saved
  }

  function reconcile(): void {
    if (state.composing) return
    if (!state.dirty || state.stored.notes === (state.text.trim() || null)) {
      acceptStored(state.dirty)
      return
    }
    state.conflict ||= state.stored.notes !== base.value.notes
    if (state.conflict) clearTimeout(timer)
  }

  function observe(next: EntryNotesVersion): void {
    if (next.rev < state.stored.rev || disposed) return
    if (next.rev === state.stored.rev && next.notes === state.stored.notes) return
    const sameNotes = next.notes === state.stored.notes
    state.stored = next
    if (sameNotes) return
    // A liveQuery echo can race ahead of the transaction's promise. Only its receipt
    // tells us whether to advance the base for text typed during that transaction.
    if (!state.saving) reconcile()
  }

  function schedule(): void {
    if (state.saving || state.composing) return
    if ((state.text.trim() || null) === state.stored.notes) {
      acceptStored()
    } else if (base.value.notes !== state.stored.notes) {
      state.conflict = true
    } else if (!state.conflict && !state.failure) {
      timer = setTimeout(() => void flush(), 500)
    }
  }

  function edit(text: string): void {
    if (disposed || text === state.text) return
    clearTimeout(timer)
    if (!state.dirty) base.value = state.stored
    state.text = text
    state.dirty = true
    state.saved = false
    state.failure = null
    retriedClosure = false
    generation++
    schedule()
  }

  // v-model won't emit intermediate IME input. Pin the version the user actually
  // saw, but don't autosave candidate text or replace it with a liveQuery update.
  function beginComposition(): void {
    if (disposed || composition) return
    clearTimeout(timer)
    composition = { text: state.text, dirty: state.dirty }
    if (!state.dirty) base.value = state.stored
    state.composing = true
    state.dirty = true
    state.saved = false
    generation++
  }

  function endComposition(text = state.text): void {
    if (!composition || disposed) return
    const cancelled = !composition.dirty && composition.text === text
    edit(text)
    composition = null
    state.composing = false
    if (cancelled) acceptStored()
    else schedule()
  }

  function flush(): Promise<void> {
    clearTimeout(timer)
    return serialize(async () => {
      while (state.dirty && !state.composing && !state.conflict && !state.failure) {
        if (disposed) return
        const submitted = generation
        const text = state.text
        state.saving = true
        let result: WriteResult<EntryNotesResult>
        try {
          result = await save(base.value, text)
        } catch {
          result = { kind: 'failed' }
        }
        state.saving = false
        if (result.kind !== 'ok') {
          state.failure = result.kind === 'stale' ? result.reason : result.kind
          if (!composition && (state.text.trim() || null) === state.stored.notes) acceptStored()
          else if (state.stored.notes !== base.value.notes) reconcile()
          return
        }
        const { version, writtenFrom } = result.value
        if (writtenFrom !== null) {
          const from = ownWrites?.to === writtenFrom ? ownWrites.from : writtenFrom
          ownWrites = { from, to: version.rev }
        }
        if (version.rev >= state.stored.rev) state.stored = version
        const committed = version.notes === (text.trim() || null)
        if (committed) base.value = version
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
    snapshot() {
      return {
        base: base.value,
        stored: state.stored,
        entered: state.text,
        conflict: state.conflict,
        composition: state.composing ? composition : null,
        saving: state.saving,
      }
    },
    focus() {
      state.focusRequest++
    },
    edit,
    beginComposition,
    endComposition,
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
      base.value = shown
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

// A save receipt can make the cue clean before the live row reflects the committed version.
export function canRemoveEntry(entry: SetlistEntryRecord, cue: EntryNotes): boolean {
  const state = cue.state
  return (
    !state.dirty &&
    !state.saving &&
    !state.composing &&
    !state.conflict &&
    !state.failure &&
    state.stored.rev === localRevOf(entry) &&
    state.stored.notes === (entry.notes ?? null)
  )
}
