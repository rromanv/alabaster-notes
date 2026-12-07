import { afterEach, describe, expect, it } from 'vitest'

import {
  beginConfirmedSwitch,
  endConfirmedSwitch,
  flushAll,
  forget,
  generations,
  isDiscarding,
  keep,
  recoveryFor,
  recoveryToOffer,
  registerEditor,
  resetUnsaved,
  restoreOutcome,
  unsavedEditors,
  type OpenEditor,
} from '@/editor/unsaved'

/** Unsaved chart text across account switches (B3 PLAN.md §9.5, §18 AM1–AM2). */
const ALICE = { userId: 'u-alice', libraryId: 'l-alice' }
const CAROL = { userId: 'u-carol', libraryId: 'l-carol' }

afterEach(() => {
  resetUnsaved()
})

function editor(saves: boolean, unsaved = true): OpenEditor & { inert: boolean } {
  const state = { unsaved, inert: false }
  return {
    get inert() {
      return state.inert
    },
    flush: () => {
      if (saves) state.unsaved = false
      return Promise.resolve(saves)
    },
    hasUnsaved: () => state.unsaved,
    risk: () => (state.unsaved ? 'changes' : null),
    title: () => 'Luz',
    exportCopy: () => Promise.resolve(),
    setInert: (inert) => {
      state.inert = inert
    },
    generation: () => 1,
  }
}

describe('open editors', () => {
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
    const hold = beginConfirmedSwitch()
    expect(open.inert).toBe(true)
    expect(isDiscarding()).toBe(true)
    hold.release()
    expect(open.inert).toBe(false)
    expect(isDiscarding()).toBe(false)
  })

  it('makes a chart opened during the switch read-only too (Sol R2)', () => {
    const hold = beginConfirmedSwitch()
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
    beginConfirmedSwitch()
    const incoming = editor(false)
    registerEditor(incoming)
    expect(incoming.inert).toBe(true)
    endConfirmedSwitch()
    expect(incoming.inert).toBe(false)
    expect(isDiscarding()).toBe(false)
  })
})

describe('recovery after a switch in another window', () => {
  const recovery = {
    owner: ALICE,
    songId: 's1',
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
})
