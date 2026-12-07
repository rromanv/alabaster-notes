import { afterEach, describe, expect, it } from 'vitest'

import {
  beginConfirmedSwitch,
  flushAll,
  forget,
  generations,
  isDiscarding,
  keep,
  recoveryFor,
  registerEditor,
  resetUnsaved,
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
})
