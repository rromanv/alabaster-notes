// @vitest-environment jsdom
import { deleteCharBackward, insertNewline } from '@codemirror/commands'
import { EditorSelection } from '@codemirror/state'
import { afterEach, describe, expect, it } from 'vitest'

import { candidates, openChordAt } from '@/editor/source/complete'
import { sourceContextAt } from '@/editor/source/context'
import { cursorOffset, createSourceEditor, type SourceEditor } from '@/editor/source/create'
import { highlightSegment, segmentsOf } from '@/editor/source/highlight'
import { chartProblems } from '@/editor/source/lint'
import { toOffset, toPos } from '@/editor/source/offsets'
import { parseChart } from '@/music'

/**
 * Source mode in a real CodeMirror view (B3 PLAN.md §4, §18 AM3): the saved text is always exact,
 * line endings are never rewritten by Enter, typing or deleting, and positions map both ways.
 */
// jsdom has no `execCommand`, which CodeMirror's focus handling calls.
Object.assign(document, { execCommand: () => false })

let editors: SourceEditor[] = []
afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors = []
})

function eolOf(text: string): string {
  return /\r\n|\r|\n/.exec(text)?.[0] ?? '\n'
}

function open(text: string) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  const parent = document.createElement('div')
  root.append(parent)
  const changes: string[] = []
  const editor = createSourceEditor({
    parent,
    root,
    text,
    eol: eolOf(text),
    label: 'Chart',
    handlers: {
      onChange: (next) => changes.push(next),
      onContext: () => undefined,
      onUndo: () => undefined,
      onRedo: () => undefined,
      onSave: () => undefined,
      completions: () => ({ suggestions: ['G', 'C', 'D'], songChords: ['Em'] }),
    },
  })
  editors.push(editor)
  const view = editor.view
  return {
    editor,
    changes,
    text: () => view.state.sliceDoc(),
    at(offset: number) {
      view.dispatch({
        selection: EditorSelection.cursor(toPos(view.state.doc, offset, editor.eol)),
      })
    },
    type(insert: string) {
      const { from, to } = view.state.selection.main
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: 'input.type',
      })
    },
    enter() {
      insertNewline({
        state: view.state,
        dispatch: (tr) => {
          view.dispatch(tr)
        },
      })
    },
    backspace() {
      deleteCharBackward(view)
    },
  }
}

describe('Source editor', () => {
  it('reads and keeps CRLF, CR, mixed endings and a BOM exactly', () => {
    for (const text of ['A\r\nB\r\n', 'A\rB', 'A\r\nB\nC\rD', '\uFEFF[G]Hola\nfin']) {
      const harness = open(text)
      expect(harness.text()).toBe(text)
    }
  })

  it('Enter inserts a plain line break and never eats an existing one (§18 AM3)', () => {
    const harness = open('A\r\nB\nC')
    harness.at(4)
    harness.enter()
    expect(harness.text()).toBe('A\r\nB\r\n\nC')
  })

  it('typing at the end of a CRLF line in an LF chart stays on that line', () => {
    const harness = open('one\ntwo\r\nthree')
    harness.at('one\ntwo'.length)
    harness.type('!')
    expect(harness.text()).toBe('one\ntwo!\r\nthree')
    expect(parseChart(harness.text()).lines.map((line) => line.text)).toEqual([
      'one',
      'two!',
      'three',
    ])
  })

  it('typing at the start of a line after a CRLF in a CR chart stays on that line', () => {
    const harness = open('one\rtwo\r\nthree')
    harness.at('one\rtwo\r\n'.length)
    harness.type('x')
    expect(harness.text()).toBe('one\rtwo\r\nxthree')
  })

  it('Backspace across a CRLF in an LF chart joins the lines, taking the whole pair', () => {
    const harness = open('one\ntwo\r\nthree')
    harness.at('one\ntwo\r\n'.length)
    harness.backspace()
    expect(harness.text()).toBe('one\ntwothree')
  })

  it('pasted and typed line breaks take the chart’s ending', () => {
    const harness = open('a\r\nb')
    harness.at(1)
    harness.type('\nx\ry')
    expect(harness.text()).toBe('a\r\nx\r\ny\r\nb')
  })

  it('session replacements are exact, and undo of a non-preferred break is exact too', () => {
    const harness = open('A\r\nB\nC')
    harness.editor.replace('A\r\nB\nC\rD', 9)
    expect(harness.text()).toBe('A\r\nB\nC\rD')
    harness.editor.replace('A\r\nB\nC', null)
    expect(harness.text()).toBe('A\r\nB\nC')
    harness.editor.replace('A\r\nX\r\nB\nC', 4)
    expect(harness.text()).toBe('A\r\nX\r\nB\nC')
    expect(cursorOffset(harness.editor)).toBe(4)
    // The session's own changes are never reported back as edits.
    expect(harness.changes).toEqual([])
  })

  it('palette edits go through text offsets', () => {
    const harness = open('{t: x}\r\n[G]Hola')
    harness.editor.edit('{t: x}\r\n[G]Ho'.length, '{t: x}\r\n[G]Ho'.length, '[C]', 0)
    expect(harness.text()).toBe('{t: x}\r\n[G]Ho[C]la')
    expect(harness.changes.at(-1)).toBe('{t: x}\r\n[G]Ho[C]la')
  })
})

describe('Source helpers', () => {
  it('maps positions and offsets both ways on CRLF', () => {
    const harness = open('ab\r\ncd\r\nef')
    const doc = harness.editor.view.state.doc
    for (const offset of [0, 1, 2, 4, 5, 6, 8, 10]) {
      expect(toOffset(doc, toPos(doc, offset, '\r\n'), '\r\n')).toBe(offset)
    }
  })

  it('highlights each source line on its own, even inside one CodeMirror line', () => {
    expect(highlightSegment('[G]Hola {c: x} # nota', false).map((mark) => mark.className)).toEqual([
      'cm-cp-chord',
      'cm-cp-directive',
      'cm-cp-comment',
    ])
    expect(highlightSegment('e|--3--|', true)).toEqual([
      { from: 0, to: 8, className: 'cm-cp-literal' },
    ])
    expect(highlightSegment('[G unclosed', false)).toEqual([
      { from: 0, to: 11, className: 'cm-cp-unreadable' },
    ])
    expect(segmentsOf('two[G\rthree]')).toEqual([
      { start: 0, text: 'two[G' },
      { start: 6, text: 'three]' },
    ])
  })

  it('places every issue by offset, and lists chart-wide ones without a line (§18 AM10)', () => {
    const text = 'one\r\n{start_of_tab}\r\ne|--|\r\n[Xyz]bad {key: Q}'
    const problems = chartProblems(parseChart(text))
    const chartWide = problems.filter((problem) => problem.line === null)
    expect(chartWide.map((problem) => problem.code)).toContain('unclosedBlock')
    const solfege = chartProblems(parseChart('[Do]a [Re]b [Mi]c [Fa]d'))
    expect(solfege.find((problem) => problem.code === 'solfegeChords')?.line).toBeNull()
    const located = chartProblems(parseChart('one\r\n[G]a {key: Q}'))
    const key = located.find((problem) => problem.code === 'invalidKey')
    expect(key?.line).toBe(1)
    // Placed on the token itself, by its offset in the text.
    expect(key?.from).toBe('one\r\n[G]a {key: '.length)
  })

  it('opens completion only after an unclosed [ on the cursor’s own line', () => {
    expect(openChordAt('[G]Ho [E')).toEqual({ start: 7, prefix: 'E' })
    expect(openChordAt('[G]Ho')).toBeNull()
    expect(openChordAt('[*cue')).toBeNull()
    expect(openChordAt('one [x\rtwo')).toBeNull()
    expect(candidates({ suggestions: ['G', 'Bm7b5'], songChords: ['G', 'Chorus'] })).toEqual([
      'G',
      'Bm7b5',
    ])
  })

  it('knows when the cursor is on a chord, in lyrics or somewhere locked', () => {
    const text = '{title: x}\n[G]Hola # n\n{sot}\ne|--|\n{eot}'
    expect(sourceContextAt(text, 3).kind).toBe('locked')
    expect(sourceContextAt(text, '{title: x}\n[G'.length)).toMatchObject({
      kind: 'chord',
      inner: 'G',
    })
    expect(sourceContextAt(text, '{title: x}\n[G]Ho'.length).kind).toBe('cursor')
    expect(sourceContextAt(text, '{title: x}\n[G]Hola # '.length).kind).toBe('locked')
    expect(sourceContextAt(text, '{title: x}\n[G]Hola # n\n{sot}\ne|'.length).kind).toBe('locked')
  })
})
