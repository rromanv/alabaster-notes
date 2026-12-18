import { afterEach, describe, expect, it } from 'vitest'
import { reactive, ref } from 'vue'

import {
  beginConfirmedSwitch,
  checkpoint,
  registerDirtyForm,
  confirmedSwitchRunning,
  flushAll,
  forget,
  generations,
  keep,
  lettingGo,
  recoveriesOf,
  recoveryFor,
  recoveryToOffer,
  registerEditor,
  resetUnsaved,
  snapshotUnresolvedDrafts,
  restoreOutcome,
  unsavedEditors,
  type ConfirmedSwitch,
  type OpenEditor,
} from '@/editor/unsaved'

function begin(): ConfirmedSwitch {
  const hold = beginConfirmedSwitch()
  if (hold === null) throw new Error('a switch is already running')
  return hold
}

/** Unsaved chart text across account switches (B3 PLAN.md §9.5, §18 AM1–AM2). */
const ALICE = { userId: 'u-alice', libraryId: 'l-alice' }
const CAROL = { userId: 'u-carol', libraryId: 'l-carol' }

afterEach(() => {
  resetUnsaved()
})

interface FakeState {
  unsaved: boolean
  inert: boolean
  /** A conflict holds the chart: another window deleted or replaced it. */
  conflict: boolean
  /** What storage says when read now. */
  stored: boolean | 'unreadable'
}

function editor(
  saves: boolean,
  unsaved = true,
): OpenEditor & { readonly inert: boolean; readonly state: FakeState } {
  const state: FakeState = { unsaved, inert: false, conflict: false, stored: true }
  return {
    state,
    get inert() {
      return state.inert
    },
    flush: () => {
      if (saves) state.unsaved = false
      return Promise.resolve(saves)
    },
    hasUnsaved: () => state.unsaved || state.conflict,
    risk: () => (state.unsaved ? 'changes' : state.conflict ? 'conflict' : null),
    stored: () =>
      state.stored === 'unreadable'
        ? Promise.reject(new Error('unreadable'))
        : Promise.resolve(state.stored),
    title: () => 'Luz',
    exportCopy: () => Promise.resolve(true),
    setInert: (inert) => {
      state.inert = inert
    },
    generation: () => 1,
  }
}

describe('open editors', () => {
  it('revokes consent on dirty-to-dirty edits and recovery changes even after revert', async () => {
    const input = ref('Box')
    const unregister = registerDirtyForm(
      () => input.value !== '',
      () => input.value,
    )
    const first = checkpoint()
    const hold = begin()
    input.value = 'Crate'
    input.value = 'Box'
    expect(checkpoint()).not.toBe(first)
    expect(checkpoint()).not.toContain('Box')
    expect(await hold.stillAsShown()).toBe(false)
    hold.release()
    unregister()
    const another = begin()
    const before = checkpoint()
    const recovery = {
      owner: ALICE,
      songId: 'box',
      title: 'Title',
      arrangementId: null,
      text: 'Notes',
      baseRev: null,
      baseText: null,
    }
    keep(recovery)
    forget(recovery)
    expect(await another.stillAsShown()).toBe(false)
    expect(checkpoint()).not.toBe(before)
    another.release()
  })
  it('saves every editor first and reports what still couldn’t be saved', async () => {
    registerEditor(editor(true))
    const stuck = editor(false)
    registerEditor(stuck)
    expect(await flushAll()).toBe(false)
    expect(unsavedEditors()).toEqual([stuck])
    expect(generations()).toEqual([1, 1])
  })

  it('makes every editor read-only during a confirmed switch, and lets go if it didn’t happen', () => {
    const open = editor(false)
    registerEditor(open)
    const hold = begin()
    expect(open.inert).toBe(true)
    expect(lettingGo(open)).toBe(true)
    hold.release()
    expect(open.inert).toBe(false)
    expect(lettingGo(open)).toBe(false)
  })

  it('lets go of each chart only as the warning showed it (Sol R7)', async () => {
    const typed = editor(false)
    const clean = editor(true, false)
    registerEditor(typed)
    registerEditor(clean)
    const hold = begin()
    expect(await hold.stillAsShown()).toBe(true)
    expect(lettingGo(typed)).toBe(true)
    expect(lettingGo(clean)).toBe(true)
    // Deleted elsewhere before this window heard: only storage knows yet.
    clean.state.stored = false
    expect(await hold.stillAsShown()).toBe(false)
    clean.state.stored = 'unreadable'
    expect(await hold.stillAsShown()).toBe(false)
    // Heard now: a conflict the warning never showed is kept, the typed text it showed isn't.
    clean.state.conflict = true
    expect(await hold.stillAsShown()).toBe(false)
    expect(lettingGo(clean)).toBe(false)
    expect(lettingGo(typed)).toBe(true)
    hold.release()
    // A chart opened while the switch waits was never shown: fine only with nothing at risk.
    clean.state.conflict = false
    clean.state.stored = true
    const again = begin()
    const late = editor(true, false)
    registerEditor(late)
    expect(await again.stillAsShown()).toBe(true)
    late.state.conflict = true
    expect(await again.stillAsShown()).toBe(false)
    expect(lettingGo(late)).toBe(false)
    again.release()
  })

  it('makes a chart opened during the switch read-only too (Sol R2)', () => {
    const hold = begin()
    const late = editor(false)
    registerEditor(late)
    expect(late.inert).toBe(true)
    hold.release()
    expect(late.inert).toBe(false)
    const after = editor(false)
    registerEditor(after)
    expect(after.inert).toBe(false)
  })

  it('makes the incoming account’s editors writable once the switch is done (Sol R3)', () => {
    const outgoing = editor(false)
    registerEditor(outgoing)
    const hold = begin()
    const incoming = editor(false)
    registerEditor(incoming)
    expect(incoming.inert).toBe(true)
    hold.release()
    expect(incoming.inert).toBe(false)
    expect(lettingGo(outgoing)).toBe(false)
  })

  it('runs one confirmed switch at a time; only it unlocks the editors (Sol R8)', () => {
    const open = editor(false)
    registerEditor(open)
    const first = begin()
    expect(confirmedSwitchRunning()).toBe(true)
    // A second confirmation while the first runs starts nothing and holds nothing.
    expect(beginConfirmedSwitch()).toBeNull()
    expect(open.inert).toBe(true)
    first.release()
    expect(open.inert).toBe(false)
    expect(confirmedSwitchRunning()).toBe(false)
    // A hold already let go can't unlock the next switch's editors.
    const second = begin()
    first.release()
    expect(open.inert).toBe(true)
    expect(confirmedSwitchRunning()).toBe(true)
    second.release()
    expect(open.inert).toBe(false)
  })
})

describe('recovery after a switch in another window', () => {
  const recovery = {
    owner: ALICE,
    songId: 's1',
    title: 'Luz',
    arrangementId: 'a1',
    baseRev: 3,
    baseText: 'base',
    text: 'mine',
  }

  it('is kept for its owner only', () => {
    keep(recovery)
    expect(recoveryFor(CAROL, 's1', 'a1')).toBeUndefined()
    expect(recoveryFor(ALICE, 's1', 'a1')).toEqual(recovery)
    expect(recoveryFor(ALICE, 's1', null)).toBeUndefined()
    forget(recovery)
    expect(recoveryFor(ALICE, 's1', 'a1')).toBeUndefined()
  })

  it('keeps a first chart under its own key', () => {
    keep({ ...recovery, arrangementId: null, baseRev: null, baseText: null })
    expect(recoveryFor(ALICE, 's1', null)?.text).toBe('mine')
    expect(recoveryFor(ALICE, 's1', 'a1')).toBeUndefined()
  })

  it('is offered for the chart opened, before the first chart, or a chart gone since', () => {
    const existing = ['a2']
    keep(recovery)
    // The chart it was kept for is open.
    expect(recoveryToOffer(ALICE, 's1', { bound: 'a1', existing: ['a1'] })).toEqual(recovery)
    // a1 is gone, so a2 opened, from an address naming a1 or from Edit Chart (Sol R2).
    expect(recoveryToOffer(ALICE, 's1', { bound: 'a2', existing })).toEqual(recovery)
    // a1 still exists and isn't the one open: it's offered there, not here.
    expect(recoveryToOffer(ALICE, 's1', { bound: 'a2', existing: ['a1', 'a2'] })).toBeNull()
    expect(recoveryToOffer(CAROL, 's1', { bound: 'a2', existing })).toBeNull()
    forget(recovery)
    // Kept before the song had a chart, opened once another window created one.
    keep({ ...recovery, arrangementId: null, baseRev: null, baseText: null })
    expect(recoveryToOffer(ALICE, 's1', { bound: 'a2', existing })?.text).toBe('mine')
  })

  it('restores straight into the same chart unchanged; anything else waits for a choice', () => {
    const stored = { localRev: 3, source: 'base' }
    expect(restoreOutcome(recovery, 'a1', stored, 1)).toBe('unchanged')
    expect(restoreOutcome(recovery, 'a1', { localRev: 4, source: 'base' }, 1)).toBe('changed')
    expect(restoreOutcome(recovery, 'a1', { localRev: 3, source: 'other' }, 1)).toBe('changed')
    // Its chart still exists but another one is open.
    expect(restoreOutcome(recovery, 'a2', stored, 2)).toBe('changed')
    expect(restoreOutcome(recovery, 'a2', null, 1)).toBe('deleted')
    const first = { ...recovery, arrangementId: null, baseRev: null, baseText: null }
    expect(restoreOutcome(first, null, null, 0)).toBe('unchanged')
    expect(restoreOutcome(first, 'a2', null, 1)).toBe('changed')
  })

  it('keeps competing drafts for the same chart until each is resolved or discarded (Astra R13)', () => {
    const first = { ...recovery, text: 'first draft' }
    const second = { ...recovery, text: 'second draft' }
    keep(first)
    keep(second)
    expect(recoveriesOf(ALICE, 's1').map((entry) => entry.text)).toEqual([
      'second draft',
      'first draft',
    ])
    expect(recoveryFor(ALICE, 's1', 'a1')).toEqual(second)
    expect(recoveryToOffer(ALICE, 's1', { bound: 'a1', existing: ['a1'] })).toEqual(second)
    forget(second)
    expect(recoveryFor(ALICE, 's1', 'a1')).toEqual(first)
    expect(recoveryToOffer(ALICE, 's1', { bound: 'a1', existing: ['a1'] })).toEqual(first)
    forget(first)
    expect(recoveryFor(ALICE, 's1', 'a1')).toBeUndefined()
    expect(recoveriesOf(ALICE, 's1')).toEqual([])
  })

  it('keeps equal text from separate occurrences and forgets only the reviewed proxy', () => {
    const first = { ...recovery, title: 'Earlier', arrangementName: 'First' }
    const latest = { ...recovery, title: 'Later', arrangementName: 'Second' }
    keep(first)
    keep(latest)
    expect(snapshotUnresolvedDrafts(ALICE)).toMatchObject([
      { songTitle: 'Later', baseText: 'base', arrangementName: 'Second' },
      { songTitle: 'Earlier', baseText: 'base', arrangementName: 'First' },
    ])
    forget({ ...latest })
    expect(recoveriesOf(ALICE, 's1')).toEqual([latest, first])
    forget(reactive(latest))
    expect(recoveriesOf(ALICE, 's1')).toEqual([first])
  })
})
