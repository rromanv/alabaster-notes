// @vitest-environment jsdom
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'

import { pasteText } from '@/editor/visual/clipboard'
import { contextOf, insertChord, removeChord, replaceChord } from '@/editor/visual/commands'
import { createVisualEditor, type VisualRefusal } from '@/editor/visual/create'
import { project } from '@/editor/visual/project'
import { docText, positionAt } from '@/editor/visual/serialize'
import { canonicalOfDoc, canonicalOfProjection, sameStructure } from '@/editor/visual/structure'

/**
 * The real visual editor, headless (B3 PLAN.md §13.1): typing, Enter, Backspace, chord commands
 * and paste give exactly the expected text, the guard refuses what would change how a line reads,
 * and after every step the document equals its own re-projection (§3.3 invariants 2 and 3).
 */
let editors: Editor[] = []
afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors = []
})

interface Harness {
  editor: Editor
  refusals: VisualRefusal[]
  changes: { text: string; kind: string }[]
  text(): string
  /** Puts the cursor at a source offset. */
  at(offset: number): void
  type(text: string): void
  key(name: string): void
}

function open(source: string): Harness {
  const projection = project(source)
  if (projection === null) throw new Error('No projection')
  const refusals: VisualRefusal[] = []
  const changes: { text: string; kind: string }[] = []
  const element = document.createElement('div')
  document.body.append(element)
  const editor = createVisualEditor({
    element,
    projection,
    label: 'Chart',
    handlers: {
      onChange: (text, kind) => changes.push({ text, kind }),
      onContext: () => undefined,
      onRefuse: (reason) => refusals.push(reason),
      onUndo: () => undefined,
      onRedo: () => undefined,
      onSave: () => undefined,
      onChordEntry: () => refusals.push('syntax'),
    },
  })
  editors.push(editor)
  const harness: Harness = {
    editor,
    refusals,
    changes,
    text: () => docText(editor.state.doc),
    at(offset) {
      const pos = positionAt(editor.state.doc, offset)
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos))),
      )
    },
    type(text) {
      for (const char of text) {
        const { view } = editor
        const { from, to } = view.state.selection
        const handled = view.someProp('handleTextInput', (handle) =>
          handle(view, from, to, char, () => view.state.tr.insertText(char, from, to)),
        )
        if (handled !== true) view.dispatch(view.state.tr.insertText(char, from, to))
      }
    },
    key(name) {
      editor.commands.keyboardShortcut(name)
    },
  }
  return harness
}

function stable(harness: Harness): void {
  const text = harness.text()
  const again = project(text)
  expect(again).not.toBeNull()
  if (again === null) throw new Error('No projection')
  expect(
    sameStructure(canonicalOfDoc(harness.editor.state.doc), canonicalOfProjection(again)),
  ).toBe(true)
}

describe('visual editor', () => {
  it('shows a chart and gives it back unchanged', () => {
    const source = '{title: Luz}\r\n{sov: Verse 1}\r\n[G]Write your [C]lyrics here\r\n{eov}\r\n'
    const harness = open(source)
    expect(harness.text()).toBe(source)
    stable(harness)
  })

  it('names a section end after its section, and gives a stray end no heading', () => {
    const harness = open('{sov: Verse 1}\n[G]a\n{eov}\n{eoc}')
    const titles = [...harness.editor.view.dom.querySelectorAll<HTMLElement>('.ce-kept-title')]
    expect(titles.map((title) => (title.hidden ? null : title.textContent))).toEqual([
      'Verse 1',
      'End of Verse 1',
      null,
    ])
  })

  it('types text without touching anything else, including Spanish and doubled spaces', () => {
    const harness = open('[G]Hola\n[C]mundo')
    harness.at('[G]Hola'.length)
    harness.type(' corazón  ')
    expect(harness.text()).toBe('[G]Hola corazón  \n[C]mundo')
    stable(harness)
  })

  it('Enter splits a line with its terminator; on the last line the first half takes the chart’s', () => {
    const crlf = open('[G]Amen\r\nend')
    crlf.at(4)
    crlf.key('Enter')
    expect(crlf.text()).toBe('[G]A\r\nmen\r\nend')
    stable(crlf)
    const last = open('one\nAmen')
    last.at('one\nAm'.length)
    last.key('Enter')
    expect(last.text()).toBe('one\nAm\nen')
    stable(last)
  })

  it('Backspace joins lines and keeps the first line’s terminator', () => {
    const harness = open('a\nb\nc')
    harness.at(2)
    harness.key('Backspace')
    expect(harness.text()).toBe('ab\nc')
    stable(harness)
    // Deleting a character inside a line is the browser's own edit; the same transaction here.
    const end = harness.editor.state.doc.content.size - 1
    harness.editor.view.dispatch(harness.editor.state.tr.delete(end - 1, end))
    expect(harness.text()).toBe('ab\n')
    stable(harness)
  })

  it('inserts, replaces and removes a chord, changing nothing else (EDT-03)', () => {
    const harness = open('[G]Write your lyrics here')
    harness.at('[G]Write your lyr'.length)
    expect(insertChord(harness.editor, 'D/F#')).toBe(true)
    expect(harness.text()).toBe('[G]Write your lyr[D/F#]ics here')
    harness.at('[G]Write your lyr[D/F#]ics here'.length)
    expect(insertChord(harness.editor, 'C')).toBe(true)
    expect(harness.text()).toBe('[G]Write your lyr[D/F#]ics here[C]')
    harness.at(0)
    expect(insertChord(harness.editor, 'Em')).toBe(true)
    expect(harness.text()).toBe('[Em][G]Write your lyr[D/F#]ics here[C]')
    // The chord at position 1 is [Em]; position 2 is [G].
    expect(replaceChord(harness.editor, 2, 'G7')).toBe(true)
    expect(harness.text()).toBe('[Em][G7]Write your lyr[D/F#]ics here[C]')
    expect(removeChord(harness.editor, 1)).toBe(true)
    expect(harness.text()).toBe('[G7]Write your lyr[D/F#]ics here[C]')
    stable(harness)
    expect(harness.changes.every((change) => change.kind === 'command')).toBe(true)
  })

  it('refuses {, # and a backslash before a chord before they reach the screen', () => {
    const harness = open('[G]a [C]b')
    harness.at(4)
    harness.type('{#')
    expect(harness.text()).toBe('[G]a [C]b')
    harness.at('[G]a '.length)
    harness.type('\\')
    expect(harness.text()).toBe('[G]a [C]b')
    expect(harness.refusals).toEqual(['syntax', 'syntax', 'syntax'])
    // `[` opens the chord field instead of typing.
    harness.type('[')
    expect(harness.text()).toBe('[G]a [C]b')
  })

  it('refuses deleting or typing over a locked line, with the locked hint', () => {
    const harness = open('{title: Luz}\n[G]Hola')
    harness.at('{title: Luz}\n'.length)
    harness.key('Backspace')
    // The first Backspace selects the locked line; the second would delete it.
    harness.key('Backspace')
    expect(harness.text()).toBe('{title: Luz}\n[G]Hola')
    expect(harness.refusals).toContain('locked')
    harness.editor.view.dispatch(
      harness.editor.state.tr.setSelection(NodeSelection.create(harness.editor.state.doc, 0)),
    )
    harness.type('x')
    expect(harness.text()).toBe('{title: Luz}\n[G]Hola')
  })

  it('refuses an edit whose line breaks would read back differently (§18 AM4)', () => {
    const harness = open('A\rB\nC')
    const doc = harness.editor.state.doc
    let from = -1
    doc.descendants((node, pos) => {
      if (node.isText && node.text === 'B') from = pos
    })
    harness.editor.view.dispatch(harness.editor.state.tr.delete(from, from + 1))
    expect(harness.text()).toBe('A\rB\nC')
    expect(harness.refusals).toEqual(['lineEnding'])
  })

  it('refuses a new line after a tab block left open at the end of the chart', () => {
    const harness = open('[G]a\n{start_of_tab}\ne|--|')
    const doc = harness.editor.state.doc
    const last = doc.child(doc.childCount - 1)
    const lyric = harness.editor.state.schema.nodes.lyric
    if (lyric === undefined) throw new Error('No lyric node')
    harness.editor.view.dispatch(
      harness.editor.state.tr.insert(
        doc.content.size,
        lyric.create(null, harness.editor.schema.text('x')),
      ),
    )
    expect(harness.text()).toBe('[G]a\n{start_of_tab}\ne|--|')
    expect(last.attrs.unclosed).toBe(true)
    expect(harness.refusals).toEqual(['locked'])
  })

  it('pastes ChordPro lines as lines and a plain phrase inline', () => {
    const harness = open('[G]Hola mundo\nfin')
    harness.at('[G]Hola'.length)
    expect(pasteText(harness.editor, ' [D]bello')).toBeNull()
    expect(harness.text()).toBe('[G]Hola [D]bello mundo\nfin')
    harness.at(harness.text().length)
    expect(pasteText(harness.editor, '\r\n{c: Softly}\n[Am]otra')).toBeNull()
    expect(harness.text()).toBe('[G]Hola [D]bello mundo\nfin\n{c: Softly}\n[Am]otra')
    stable(harness)
  })

  it('refuses a paste that would change the lines after it', () => {
    const harness = open('[G]a\n[C]b\n[D]c')
    harness.at(0)
    expect(pasteText(harness.editor, '{start_of_tab}\n')).toBe('syntax')
    expect(harness.text()).toBe('[G]a\n[C]b\n[D]c')
  })

  it('reports what the cursor is on, including one chord selected with Shift+Arrow', () => {
    const harness = open('{key: G}\n[G]Hola')
    harness.at('{key: G}\n'.length)
    const state = harness.editor.state
    const pos = state.selection.from
    harness.editor.view.dispatch(
      state.tr.setSelection(TextSelection.create(state.doc, pos, pos + 1)),
    )
    expect(contextOf(harness.editor.state)).toMatchObject({ kind: 'chord', inner: 'G', line: 1 })
    harness.at('{key: G}\n[G]Ho'.length)
    expect(contextOf(harness.editor.state)).toMatchObject({ kind: 'cursor', line: 1 })
  })
})
