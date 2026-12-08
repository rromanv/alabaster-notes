import { describe, expect, it } from 'vitest'

import { applyChange, diffText, EditHistory, MAX_STEPS } from '@/editor/history'
import { EditorSession } from '@/editor/session'

/** Undo and redo (B3 PLAN.md §8): text changes, grouped typing, barriers. */
describe('EditHistory', () => {
  it('diffs and applies changes exactly, line endings and all', () => {
    for (const [before, after] of [
      ['abc', 'abXc'],
      ['A\r\nB', 'A\r\n\r\nB'],
      ['', 'x'],
      ['same', 'same'],
      ['[G]Hola', 'Hola'],
    ] as const) {
      const change = diffText(before, after)
      expect(change === null ? before : applyChange(before, change)).toBe(after)
    }
  })

  it('merges typing until a pause, an edit elsewhere or a break', () => {
    const history = new EditHistory()
    history.record('', 'a', 'typing', 0)
    history.record('a', 'ab', 'typing', 100)
    history.record('ab', 'abc', 'typing', 200)
    // A pause starts a new step.
    history.record('abc', 'abcd', 'typing', 1500)
    expect(history.undo('abcd', 1600)).toEqual({ text: 'abc', cursor: 3 })
    expect(history.undo('abc', 1700)).toEqual({ text: '', cursor: 0 })
    expect(history.canUndo).toBe(false)
    expect(history.redo('', 1800)?.text).toBe('abc')
  })

  it('keeps a command as a step of its own, and breaks groups on request', () => {
    const history = new EditHistory()
    history.record('x', 'xa', 'typing', 0)
    history.record('xa', 'xa[G]', 'command', 10)
    history.record('xa[G]', 'xa[G]b', 'typing', 20)
    history.breakGroup()
    history.record('xa[G]b', 'xa[G]bc', 'typing', 30)
    expect(history.undo('xa[G]bc', 40)?.text).toBe('xa[G]b')
    expect(history.undo('xa[G]b', 50)?.text).toBe('xa[G]')
    expect(history.undo('xa[G]', 60)?.text).toBe('xa')
    expect(history.undo('xa', 70)?.text).toBe('x')
  })

  it('clears redo on a new edit, and a barrier stops undo and redo', () => {
    const history = new EditHistory()
    history.record('a', 'ab', 'command', 0)
    history.undo('ab', 1)
    history.record('a', 'aX', 'command', 2)
    expect(history.canRedo).toBe(false)
    history.barrier()
    expect(history.canUndo).toBe(false)
    expect(history.undo('aX', 3)).toBeNull()
  })

  it('keeps at most MAX_STEPS steps, dropping the oldest', () => {
    const history = new EditHistory()
    let text = ''
    for (let step = 0; step < MAX_STEPS + 20; step += 1) {
      history.record(text, `${text}x`, 'command', step)
      text += 'x'
    }
    let undone = 0
    while (history.undo(text, 0) !== null) {
      text = text.slice(0, -1)
      undone += 1
    }
    expect(undone).toBe(MAX_STEPS)
    expect(text).toHaveLength(20)
  })
})

describe('EditorSession', () => {
  it('undoes across modes: one history for both views (§8)', () => {
    const session = new EditorSession('[G]Hola', () => 0)
    const shown: string[] = []
    const detachVisual = session.attach({ replace: (text) => shown.push(`visual:${text}`) })
    session.edit('[G]Hola mundo', 'typing')
    detachVisual()
    session.attach({ replace: (text) => shown.push(`source:${text}`) })
    session.edit('{c: x}\n[G]Hola mundo', 'typing')
    expect(session.undo()).toBe(true)
    expect(session.undo()).toBe(true)
    expect(session.text).toBe('[G]Hola')
    expect(session.redo()).toBe(true)
    expect(session.text).toBe('[G]Hola mundo')
    expect(shown).toEqual(['source:[G]Hola mundo', 'source:[G]Hola', 'source:[G]Hola mundo'])
  })

  it('replaces behind a barrier: undo never brings back the version before', () => {
    const session = new EditorSession('mine', () => 0)
    session.edit('mine 2', 'typing')
    session.replaceAll('theirs')
    expect(session.text).toBe('theirs')
    expect(session.undo()).toBe(false)
    expect(session.text).toBe('theirs')
  })

  it('changes nothing while locked for a switch: no undo, redo or app change (§18 AM2)', () => {
    const session = new EditorSession('a', () => 0)
    session.edit('ab', 'typing')
    session.locked = true
    expect(session.undo()).toBe(false)
    session.apply('abc')
    expect(session.text).toBe('ab')
    // An edit a view let through goes nothing further, and the view shows the text again (Sol R8).
    const shown: (string | null)[] = []
    session.attach({ replace: (text) => shown.push(text) })
    session.edit('abX', 'typing')
    expect(session.text).toBe('ab')
    expect(shown).toEqual(['ab'])
    session.locked = false
    expect(session.undo()).toBe(true)
    expect(session.text).toBe('a')
  })
})
