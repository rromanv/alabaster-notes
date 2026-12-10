// @vitest-environment jsdom
import type { Editor } from '@tiptap/core'
import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'

import { onOwnLines, pasteText } from '@/editor/visual/clipboard'
import { renameSection } from '@/editor/sections'
import {
  contextOf,
  insertChord,
  removeChord,
  replaceChord,
  replaceWith,
} from '@/editor/visual/commands'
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
  it('refuses a paste that changes how the unselected text of its line reads (Sol R11)', () => {
    // A chord pasted between a `\\` and the `[` it escapes.
    const escaped = 'Vamos \\[juntos\\]'
    const first = open(escaped)
    first.at('Vamos \\'.length)
    expect(pasteText(first.editor, '[G]')).toBe('syntax')
    expect(first.text()).toBe(escaped)
    // A `\\` pasted right before a chord, which would turn it into lyric text.
    const chorded = 'Sing [G]together'
    const second = open(chorded)
    second.at('Sing '.length)
    expect(pasteText(second.editor, '\\')).toBe('syntax')
    expect(second.text()).toBe(chorded)
    // Plain words pasted between them still go in.
    expect(pasteText(second.editor, 'all ')).toBeNull()
    expect(second.text()).toBe('Sing all [G]together')
  })

  it('refuses a paste that would lock the lyric line it goes into (Astra R12)', () => {
    const chorded = 'Sing [G]together'
    const opened = open(chorded)
    opened.at('Sing '.length)
    expect(pasteText(opened.editor, '[]')).toBe('syntax')
    expect(opened.text()).toBe(chorded)
    // A chord goes in, and the line stays lyrics.
    expect(pasteText(opened.editor, '[D]')).toBeNull()
    expect(opened.text()).toBe('Sing [D][G]together')
  })

  it('refuses a paste that would lock the unselected rest of its line (Sol R10)', () => {
    const source = '[G]Sing together'
    const harness = open(source)
    harness.at('[G]Sing '.length)
    expect(pasteText(harness.editor, '{sot}')).toBe('syntax')
    expect(harness.text()).toBe(source)
    expect(harness.editor.state.doc.lastChild?.type.name).toBe('lyric')
    // A whole tab block in the middle of a line still goes in, with the line's words left as lyrics.
    expect(pasteText(harness.editor, '{sot}\ne|---|\n{eot}')).toBeNull()
    expect(harness.text()).toBe('[G]Sing \n{sot}\ne|---|\n{eot}\ntogether')
    expect(harness.editor.state.doc.lastChild?.type.name).toBe('lyric')
  })

  it('shows a chart and gives it back unchanged', () => {
    const source = '{title: Luz}\r\n{sov: Verse 1}\r\n[G]Write your [C]lyrics here\r\n{eov}\r\n'
    const harness = open(source)
    expect(harness.text()).toBe(source)
    stable(harness)
  })

  it('names a section end after its section, and shows a stray end as written', () => {
    const harness = open('{sov: Verse 1}\n[G]a\n{eov}\n{eoc}')
    const titles = [...harness.editor.view.dom.querySelectorAll<HTMLElement>('.ce-kept-title')]
    expect(titles.map((title) => (title.hidden ? null : title.textContent))).toEqual([
      'Verse 1',
      'End of Verse 1',
      null,
    ])
    const raws = [...harness.editor.view.dom.querySelectorAll<HTMLElement>('.ce-kept-raw')]
    expect(raws.map((raw) => (raw.hidden ? null : raw.textContent))).toEqual([null, null, '{eoc}'])
  })

  it('labels every other locked line with its role, above its text (§3.7)', () => {
    // The first {key} is a song detail; a later one is a key change in the chart.
    const harness = open('{title: Hola}\n{key: G}\n# a note\n{c: Softly}\n[G]a\n{key: A}')
    const kept = [...harness.editor.view.dom.querySelectorAll<HTMLElement>('.ce-kept')]
    expect(
      kept.map((line) => [
        line.querySelector<HTMLElement>('.ce-kept-title')?.textContent,
        line.querySelector<HTMLElement>('.ce-kept-raw')?.textContent,
      ]),
    ).toEqual([
      ['Song details', '{title: Hola}'],
      ['Song details', '{key: G}'],
      ['Note', '# a note'],
      ['Note', '{c: Softly}'],
      ['Chart details', '{key: A}'],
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

  it('replaces or removes only the chord the palette expects there (Opus R3)', () => {
    const harness = open('[G]Hola [C]mundo')
    const at = positionAt(harness.editor.state.doc, '[G]Hola '.length)
    expect(replaceChord(harness.editor, at, 'Am', 'G')).toBe(false)
    expect(removeChord(harness.editor, at, 'G')).toBe(false)
    expect(harness.text()).toBe('[G]Hola [C]mundo')
    expect(replaceChord(harness.editor, at, 'Am', 'C')).toBe(true)
    expect(harness.text()).toBe('[G]Hola [Am]mundo')
  })

  it('refuses a paste that would join a stray LF to a pasted break (Sol R3)', () => {
    const harness = open('top\rverse\nchorus')
    harness.at('top\rverse'.length)
    expect(pasteText(harness.editor, 'Bridge\n')).toBe('pasteBreaks')
    expect(harness.text()).toBe('top\rverse\nchorus')
  })

  it('refuses growing a chart past the length limit, where Visual can’t follow (Sol R3)', () => {
    const head = '{title: Long chart}\n'
    const source = head + 'a'.repeat(60_000 - head.length)
    const harness = open(source)
    harness.at(source.length)
    harness.type('!')
    expect(harness.text()).toBe(source)
    expect(harness.refusals).toContain('tooLong')
    expect(pasteText(harness.editor, 'more')).toBe('tooLong')
    // Below the limit, a paste that would cross it is refused the same way (Opus R4).
    const near = open(head + 'a'.repeat(59_000 - head.length))
    near.at(59_000)
    expect(pasteText(near.editor, 'b'.repeat(2000))).toBe('tooLong')
    expect(near.text()).toHaveLength(59_000)
    // Shortening it still goes through the guard.
    const end = harness.editor.state.selection.from
    harness.editor.view.dispatch(harness.editor.state.tr.delete(end - 1, end))
    expect(harness.text()).toBe(source.slice(0, -1))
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

  it('puts a pasted directive or comment on its own line (Sol R1)', () => {
    const harness = open('[G]Hola mundo\nfin')
    harness.at('[G]Hola '.length)
    expect(pasteText(harness.editor, '{c: Softly}')).toBeNull()
    expect(harness.text()).toBe('[G]Hola \n{c: Softly}\nmundo\nfin')
    stable(harness)
    expect(onOwnLines('ab', 1, 1, '# x', '\n')).toBe('\n# x\n')
    expect(onOwnLines('ab', 1, 1, 'x', '\n')).toBe('x')
    expect(onOwnLines('a\r\nb', 3, 3, '{c: y}', '\r\n')).toBe('{c: y}\r\n')
    expect(onOwnLines('\uFEFFb', 1, 1, '{c: y}', '\n')).toBe('{c: y}\n')
    // Several lines split the line at the cursor at both ends, lyrics too (§3.6, Sol R2).
    expect(onOwnLines('ab', 1, 1, '{c: y}\n[G]z', '\n')).toBe('\n{c: y}\n[G]z\n')
    expect(onOwnLines('ab', 1, 1, 'hola\n', '\n')).toBe('\nhola\n')
    const lyrics = open('beforeafter\nfin')
    lyrics.at('before'.length)
    expect(pasteText(lyrics.editor, '[G]One\n[C]Two')).toBeNull()
    expect(lyrics.text()).toBe('before\n[G]One\n[C]Two\nafter\nfin')
    stable(lyrics)
  })

  it('pastes nothing while the editor is read-only (§18 AM2)', () => {
    const harness = open('[G]Hola')
    harness.editor.setEditable(false)
    harness.at(3)
    const event = new Event('paste', { cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => 'x', types: ['text/plain'] },
    })
    harness.editor.view.dom.dispatchEvent(event)
    expect(harness.text()).toBe('[G]Hola')
  })

  it('copies the whole chart with its BOM and any part of it without (Sol R4)', () => {
    const chart = '\uFEFF[G]Verse\n[C]Chorus'
    const harness = open(chart)
    const view = harness.editor.view
    let copied = ''
    const copy = () => {
      const event = new Event('copy', { cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: {
          clearData: () => undefined,
          setData: (_type: string, text: string) => {
            copied = text
          },
        },
      })
      view.dom.dispatchEvent(event)
      return copied
    }
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)))
    expect(copy()).toBe('[G]')
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)))
    expect(copy()).toBe(chart)
    // Pasting a whole BOM chart over it keeps one BOM.
    expect(pasteText(harness.editor, '\uFEFF[D]Replacement')).toBeNull()
    expect(harness.text()).toBe('\uFEFF[D]Replacement')
  })

  it('keeps each chart’s own BOM, whichever chart a paste comes from (Neon, Sol, Opus R5)', () => {
    const plain = open('[G]Verse\n[C]Chorus')
    plain.editor.view.dispatch(
      plain.editor.state.tr.setSelection(new AllSelection(plain.editor.state.doc)),
    )
    expect(pasteText(plain.editor, '\uFEFF[D]Replacement')).toBeNull()
    expect(plain.text()).toBe('[D]Replacement')
    const empty = open('')
    expect(pasteText(empty.editor, '\uFEFF[D]New')).toBeNull()
    expect(empty.text()).toBe('[D]New')
  })

  it('updates a section end’s heading in place, keeping its key (§18 AM6, Sol R5)', () => {
    const harness = open('Verse lyrics\n{eov}')
    const key: unknown = harness.editor.state.doc.lastChild?.attrs.key
    harness.at(0)
    expect(pasteText(harness.editor, '{sov: Verse 1}\n')).toBeNull()
    expect(harness.text()).toBe('{sov: Verse 1}\nVerse lyrics\n{eov}')
    expect(harness.editor.state.doc.lastChild?.attrs.key).toBe(key)
    expect(
      harness.editor.view.dom.querySelector('.ce-kept-sectionEnd .ce-kept-title')?.textContent,
    ).toBe('End of Verse 1')
  })

  it('draws a renamed section’s end heading again (Sol R4)', () => {
    const chart = '{title: Song}\n{start_of_verse: Old name}\nVerse lyrics\n{end_of_verse}'
    const harness = open(chart)
    const renamed = renameSection(chart, 0, 'New name')
    if (!renamed.ok) throw new Error(renamed.reason)
    const projection = project(renamed.source)
    if (projection === null) throw new Error('No projection')
    replaceWith(harness.editor, projection, { cursor: null, fromSession: true })
    expect(harness.text()).toBe(renamed.source)
    const dom = harness.editor.view.dom
    expect(dom.querySelector('.ce-kept-sectionStart .ce-kept-title')?.textContent).toBe('New name')
    expect(dom.querySelector('.ce-kept-sectionEnd .ce-kept-title')?.textContent).toBe(
      'End of New name',
    )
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

  it('decorates explicit and comment-style sections as tonal cards while keeping round-trip exact', () => {
    const source = [
      '{title: Battle Belongs}',
      '{ccli: 7148126}',
      '',
      '{c: Intro}',
      '[G]   [C2]',
      '',
      '{c: Verse 1}',
      '[G]When all I see is the battle',
      '',
      '{start_of_chorus: Chorus}',
      '[C2]So when I fight',
      '{end_of_chorus}',
      '',
      '{c: Bridge}',
      '[C2]Almighty fortress',
    ].join('\n')
    const harness = open(source)
    expect(harness.text()).toBe(source)
    stable(harness)

    const dom = harness.editor.view.dom
    const starts = [...dom.querySelectorAll<HTMLElement>('.ce-card-start')]
    expect(
      starts.map((el) => [
        el.dataset.sectionHeading,
        el.dataset.tone,
        el.querySelector<HTMLElement>('.ce-kept-title')?.textContent,
        el.querySelector<HTMLElement>('.ce-kept-raw')?.hidden,
      ]),
    ).toEqual([
      ['true', 'muted', 'Intro', true],
      ['true', 'verse', 'Verse 1', true],
      ['true', 'chorus', 'Chorus', true],
      ['true', 'bridge', 'Bridge', true],
    ])
    // Chord-only Intro line is included in the Intro card; separator blanks stay outside cards.
    const ends = [...dom.querySelectorAll<HTMLElement>('.ce-card-end')]
    expect(ends).toHaveLength(4)
    expect(ends[0]?.classList.contains('ce-lyric')).toBe(true)
    expect(ends[0]?.classList.contains('ce-card-muted')).toBe(true)
    expect(ends[2]?.classList.contains('ce-kept-sectionEnd')).toBe(true)
    expect(ends[2]?.classList.contains('ce-card-chorus')).toBe(true)

    // Typing inside a comment-section card keeps exact byte-for-byte source and card structure.
    harness.at(source.indexOf('battle') + 'battle'.length)
    harness.type('!')
    expect(harness.text()).toBe(source.replace('battle', 'battle!'))
    stable(harness)
    expect(dom.querySelectorAll('.ce-card-start')).toHaveLength(4)

    // Renaming a section preserves .ce-card decoration classes on updated NodeViews.
    const renamed = renameSection(harness.text(), 2, 'Refrain')
    if (!renamed.ok) throw new Error(renamed.reason)
    const nextProj = project(renamed.source)
    if (nextProj === null) throw new Error('No projection')
    replaceWith(harness.editor, nextProj, { cursor: null, fromSession: true })
    const chorusEnd = dom.querySelector<HTMLElement>('.ce-kept-sectionEnd')
    expect(chorusEnd?.classList.contains('ce-card')).toBe(true)
    expect(chorusEnd?.classList.contains('ce-card-chorus')).toBe(true)
    expect(chorusEnd?.querySelector('.ce-kept-title')?.textContent).toBe('End of Refrain')

    // Mid-section {tempo}/{time} does not split an explicit card, and a bodyless trailing comment cue stays plain.
    const withMidTempo = [
      '{start_of_bridge: Bridge}',
      '{tempo: 92}',
      '[Em]Lift high the name',
      '{end_of_bridge}',
      '',
      '{c: Chorus}',
    ].join('\n')
    const midHarness = open(withMidTempo)
    expect(midHarness.editor.view.dom.querySelectorAll('.ce-card-start')).toHaveLength(1)
    const bridgeEnd = midHarness.editor.view.dom.querySelector<HTMLElement>('.ce-kept-sectionEnd')
    expect(bridgeEnd?.classList.contains('ce-card-bridge')).toBe(true)
    expect(bridgeEnd?.classList.contains('ce-card-end')).toBe(true)
    const trailingNote = midHarness.editor.view.dom.querySelector<HTMLElement>('.ce-kept-note')
    expect(trailingNote?.dataset.sectionHeading).toBeUndefined()
    expect(trailingNote?.classList.contains('ce-card')).toBe(false)
  })
})

describe('visual editor, a long chart (§14)', () => {
  it('serializes and projects a 60,000-character chart in under 50 ms', () => {
    const verse =
      '{sov: Verse}\n[G]Amazing [D/F#]grace how [Em7]sweet the [C]sound\n{eov}\n# note\n'
    let source = '{title: Long}\n'
    while (source.length + verse.length <= 60_000) source += verse
    const harness = open(source)
    const best = (run: () => unknown): number => {
      let fastest = Infinity
      for (let round = 0; round < 5; round += 1) {
        const started = process.threadCpuUsage()
        run()
        const used = process.threadCpuUsage(started)
        fastest = Math.min(fastest, (used.user + used.system) / 1000)
      }
      return fastest
    }
    expect(harness.text()).toBe(source)
    expect(best(() => docText(harness.editor.state.doc))).toBeLessThan(50)
    expect(best(() => project(source))).toBeLessThan(50)
  })
})
