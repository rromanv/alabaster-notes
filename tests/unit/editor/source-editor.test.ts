// @vitest-environment jsdom
import {
  acceptCompletion,
  CompletionContext,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete'
import { deleteCharBackward, insertNewline, transposeChars } from '@codemirror/commands'
import { EditorSelection } from '@codemirror/state'
import { runScopeHandlers } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  candidates,
  chordCompletions,
  closingBracket,
  inLiteral,
  openChordAt,
} from '@/editor/source/complete'
import { sourceContextAt } from '@/editor/source/context'
import {
  cursorOffset,
  createSourceEditor,
  diagnosticsOf,
  type SourceEditor,
} from '@/editor/source/create'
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
  const refusals: number[] = []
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
      onRefuse: () => refusals.push(1),
      completions: () => ({ suggestions: ['G', 'C', 'D'], songChords: ['Em'] }),
    },
  })
  editors.push(editor)
  const view = editor.view
  return {
    editor,
    changes,
    refusals,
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
    /** A key through the editor's real key bindings. */
    press(key: string, shiftKey = false) {
      return runScopeHandlers(view, new KeyboardEvent('keydown', { key, shiftKey }), 'editor')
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

  it('Alt-Up and Alt-Down keep existing mixed CRLF and CR line endings intact (Astra R13)', () => {
    const crlf = open('Intro\nVerse\r\nChorus\nEnd')
    crlf.at(crlf.text().indexOf('Chorus'))
    expect(
      runScopeHandlers(
        crlf.editor.view,
        new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true }),
        'editor',
      ),
    ).toBe(true)
    expect(crlf.text()).toBe('Intro\nChorus\nVerse\r\nEnd')

    const cr = open('Intro\nVerse\rBridge\nChorus\nEnd')
    cr.at(cr.text().indexOf('Chorus'))
    expect(
      runScopeHandlers(
        cr.editor.view,
        new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true }),
        'editor',
      ),
    ).toBe(true)
    expect(cr.text()).toBe('Intro\nChorus\nVerse\rBridge\nEnd')

    // Moving a CRLF line onto EOF would strip its `\n` into a trailing `\r`: refused instead.
    const eof = open('Intro\nVerse\r\nChorus')
    eof.at(eof.text().indexOf('Chorus'))
    runScopeHandlers(
      eof.editor.view,
      new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true }),
      'editor',
    )
    expect(eof.text()).toBe('Intro\nVerse\r\nChorus')
  })

  it('Shift-Alt-Up/Down keeps uniform CRLF/CR and mixed line endings intact (Astra, Neon, Opus R14)', () => {
    const crlf = open('Intro\r\nVerse one\r\nVerse two\r\nChorus')
    crlf.editor.view.dispatch({
      selection: EditorSelection.range(
        crlf.editor.view.state.doc.line(2).from,
        crlf.editor.view.state.doc.line(3).to,
      ),
    })
    expect(
      runScopeHandlers(
        crlf.editor.view,
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, altKey: true }),
        'editor',
      ),
    ).toBe(true)
    expect(crlf.text()).toBe('Intro\r\nVerse one\r\nVerse two\r\nVerse one\r\nVerse two\r\nChorus')

    const cr = open('Intro\rVerse\rChorus\rEnd')
    cr.editor.view.dispatch({
      selection: EditorSelection.range(
        cr.editor.view.state.doc.line(2).from,
        cr.editor.view.state.doc.line(3).to,
      ),
    })
    expect(
      runScopeHandlers(
        cr.editor.view,
        new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, altKey: true }),
        'editor',
      ),
    ).toBe(true)
    expect(cr.text()).toBe('Intro\rVerse\rChorus\rVerse\rChorus\rEnd')

    // Duplicating a trailing-CR line downward in an LF chart would join `\r` + `\n`: refused.
    const strayCr = open('A\nB\r')
    strayCr.at(strayCr.text().indexOf('B'))
    runScopeHandlers(
      strayCr.editor.view,
      new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, altKey: true }),
      'editor',
    )
    expect(strayCr.text()).toBe('A\nB\r')
  })

  it('transposeChars (Ctrl-T) allows normal line-break swaps and refuses splitting CRLF (Opus R14)', () => {
    const lf = open('AB\nCD')
    lf.at(2)
    expect(transposeChars(lf.editor.view)).toBe(true)
    expect(lf.text()).toBe('A\nBCD')

    const mixed = open('A\nB\r\nC')
    mixed.at('A\nB\r'.length)
    transposeChars(mixed.editor.view)
    expect(mixed.text()).toBe('A\nB\r\nC')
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

  it('Enter and Shift+Enter through the real key bindings add one plain break (Opus R1)', () => {
    for (const shift of [false, true]) {
      const harness = open('one\ntwo \r\nthree')
      harness.at('one\ntwo'.length)
      expect(harness.press('Enter', shift)).toBe(true)
      expect(harness.text()).toBe('one\ntwo\n \r\nthree')
      const indented = open('  [G]Hola amigo')
      indented.at('  [G]Hola'.length)
      indented.press('Enter', shift)
      expect(indented.text()).toBe('  [G]Hola\n amigo')
    }
  })

  it('a new break never joins a stray ending beside it into one pair (Sol R1)', () => {
    // An LF chart with a stray `\r`: Enter after it goes before it.
    const lf = open('top\nabc\rdef\nend')
    lf.at('top\nabc\r'.length)
    lf.press('Enter')
    expect(lf.text()).toBe('top\nabc\n\rdef\nend')
    expect(parseChart(lf.text()).lines.map((line) => line.text)).toEqual([
      'top',
      'abc',
      '',
      'def',
      'end',
    ])
    // A CR chart with a stray `\n`: Enter before it goes after it.
    const cr = open('top\rabc\ndef\rend')
    cr.at('top\rabc'.length)
    cr.press('Enter')
    expect(cr.text()).toBe('top\rabc\n\rdef\rend')
    expect(parseChart(cr.text()).lines).toHaveLength(5)
  })

  it('a deletion that would join a stray CR to an LF is refused, not merged (Sol R2)', () => {
    const harness = open('top\nabc\rD\ndef')
    harness.at('top\nabc\rD'.length)
    harness.backspace()
    // Keeping the empty line would need a rewritten ending (§18 AM3), so nothing changes.
    expect(harness.text()).toBe('top\nabc\rD\ndef')
    expect(harness.changes).toEqual([])
    // Anywhere else, Backspace works as usual.
    harness.at('top\nab'.length)
    harness.backspace()
    expect(harness.text()).toBe('top\nac\rD\ndef')
  })

  it('a pasted line over a selection keeps a stray CR before it apart (Sol R2)', () => {
    const harness = open('top\nabc\rD text\ndef')
    const from = 'top\nabc\r'.length
    harness.editor.view.dispatch({ selection: EditorSelection.range(from, from + 1) })
    const event = new Event('paste', { cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => '\nNew' } })
    harness.editor.view.contentDOM.dispatchEvent(event)
    expect(parseChart(harness.text()).lines.map((line) => line.text)).toEqual([
      'top',
      'abc',
      '',
      'New text',
      'def',
    ])
    // In a CR chart, a typed line ending just before a stray LF stays apart from it too.
    const cr = open('top\rabc\nxyz\rend')
    const at = 'top\rabc'.length
    cr.editor.view.dispatch({ selection: EditorSelection.range(at - 1, at) })
    cr.type('X\r')
    expect(parseChart(cr.text()).lines.map((line) => line.text)).toEqual([
      'top',
      'abX',
      '',
      'xyz',
      'end',
    ])
  })

  it('moves every pasted break past a stray CR, and every stray LF past an inserted CR (Sol, Neon R3)', () => {
    // Two leading breaks after a stray `\r` in an LF chart (Sol's case).
    const paste = open('top\nverse\rchorus\nend')
    paste.at('top\nverse\r'.length)
    const event = new Event('paste', { cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => '\n\nBridge' } })
    paste.editor.view.contentDOM.dispatchEvent(event)
    expect(parseChart(paste.text()).lines.map((line) => [line.text, line.terminator])).toEqual([
      ['top', '\n'],
      ['verse', '\n'],
      ['', '\n'],
      ['', '\r'],
      ['Bridgechorus', '\n'],
      ['end', ''],
    ])
    // A break replacing the text between a stray `\r` and a blank line (Neon's case).
    const blank = open('top\nabc\rD\n\ndef')
    blank.editor.view.dispatch({
      selection: EditorSelection.range('top\nabc\r'.length, 'top\nabc\rD'.length),
    })
    expect(blank.press('Enter')).toBe(true)
    expect(parseChart(blank.text()).lines.map((line) => line.text)).toEqual([
      'top',
      'abc',
      '',
      '',
      '',
      'def',
    ])
    // A CR chart's Enter before two stray LFs.
    const cr = open('top\rabc\n\ndef\rend')
    cr.at('top\rabc'.length)
    cr.press('Enter')
    expect(parseChart(cr.text()).lines.map((line) => line.text)).toEqual([
      'top',
      'abc',
      '',
      '',
      'def',
      'end',
    ])
    expect([paste, blank, cr].every((harness) => harness.refusals.length === 0)).toBe(true)
  })

  it('says why when it refuses an edit that would join two breaks (Opus, Neon R3)', () => {
    const harness = open('top\nabc\rD\ndef')
    harness.at('top\nabc\rD'.length)
    harness.backspace()
    expect(harness.text()).toBe('top\nabc\rD\ndef')
    expect(harness.refusals).toHaveLength(1)
  })

  it('a session change that completes a CRLF pair shows as a line break', () => {
    const harness = open('A\r\nB\rC\r\n')
    harness.editor.replace('A\r\nB\r\nC\r\n', null)
    expect(harness.text()).toBe('A\r\nB\r\nC\r\n')
    expect(harness.editor.view.state.doc.lines).toBe(4)
  })

  it('accepting a completion inserts the chord and its closing bracket', () => {
    const harness = open('{t: x}\r\n[G]Hola [E')
    const view = harness.editor.view
    const pos = view.state.doc.length
    const source = chordCompletions(() => ({ suggestions: ['G', 'Em7'], songChords: [] }))
    const result = source(new CompletionContext(view.state, pos, true, view))
    expect(result).not.toBeNull()
    if (result === null || result instanceof Promise) return
    const option = result.options.find((entry) => entry.label === 'Em7')
    if (option === undefined || typeof option.apply !== 'function') throw new Error('no apply')
    option.apply(view, option, result.from, pos)
    expect(harness.text()).toBe('{t: x}\r\n[G]Hola [Em7]')
    expect(cursorOffset(harness.editor)).toBe(harness.text().length)
    // An existing `]` isn't doubled.
    const closed = open('[G]Hola [E]la')
    const at = '[G]Hola [E'.length
    closed.at(at)
    const next = source(
      new CompletionContext(closed.editor.view.state, at, true, closed.editor.view),
    )
    if (next === null || next instanceof Promise) throw new Error('no completion')
    const g = next.options.find((entry) => entry.label === 'G')
    if (typeof g?.apply !== 'function') throw new Error('no apply')
    g.apply(closed.editor.view, g, next.from, at)
    expect(closed.text()).toBe('[G]Hola [G]la')
  })

  it('a completion inside a closed chord replaces its whole name and keeps its bracket (Sol R5)', async () => {
    const harness = open('[Am]Hola')
    harness.at(2)
    const source = chordCompletions(() => ({ suggestions: ['A7'], songChords: [] }))
    const result = source(new CompletionContext(harness.editor.view.state, 2, true))
    if (result === null || result instanceof Promise) throw new Error('no completion')
    const pick = result.options[0]
    if (pick === undefined || typeof pick.apply !== 'function') throw new Error('no completion')
    pick.apply(harness.editor.view, pick, result.from, 2)
    expect(harness.text()).toBe('[A7]Hola')
    expect(cursorOffset(harness.editor)).toBe('[A7]'.length)
    // Through the real popup and Enter, as Sol found it.
    Object.assign(Range.prototype, { getClientRects: () => [] })
    const popup = open('[G7]Hola')
    popup.editor.view.focus()
    popup.at(2)
    expect(startCompletion(popup.editor.view)).toBe(true)
    await vi.waitFor(() => {
      expect(currentCompletions(popup.editor.view.state).map((item) => item.label)).toContain('G')
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(acceptCompletion(popup.editor.view)).toBe(true)
    expect(popup.text()).toBe('[G]Hola')
    expect(closingBracket('[G7]Hola', 2)).toBe(1)
    // The lexer's chord, spaces and all (Sol, Opus R6).
    expect(closingBracket('[G7 ]Hola', 2)).toBe(2)
    expect(closingBracket('[G hold]la', 2)).toBe(5)
    // A `[` still being typed before another chord isn't that chord.
    expect(closingBracket('[G Hola [C]la', 2)).toBeNull()
    expect(closingBracket('[G7\rx]', 2)).toBeNull()
    expect(closingBracket('[x\r[G7]', 5)).toBe(1)
    // Malformed text after the chord, or before it, doesn't hide its `]` (Sol, Opus, Neon R7).
    expect(closingBracket('[G7]Hola [C', 2)).toBe(1)
    expect(closingBracket('[G7] Hola {c: x', 2)).toBe(1)
    expect(closingBracket('[C Hola [G7]la', 10)).toBe(1)
  })

  it('read-only takes no edit from the musician, Enter and Shift+Enter included (Sol R8)', () => {
    const harness = open('[G]Hola')
    harness.editor.setReadOnly(true)
    harness.at(7)
    expect(harness.press('Enter')).toBe(true)
    expect(harness.press('Enter', true)).toBe(true)
    harness.enter()
    harness.type('x')
    harness.backspace()
    expect(harness.text()).toBe('[G]Hola')
    expect(harness.changes).toEqual([])
    // The session's own changes still show.
    harness.editor.replace('[G]Hola amigo', null)
    expect(harness.text()).toBe('[G]Hola amigo')
    expect(harness.changes).toEqual([])
    harness.editor.setReadOnly(false)
    harness.at(13)
    harness.enter()
    expect(harness.text()).toBe('[G]Hola amigo\n')
    expect(harness.changes).toEqual(['[G]Hola amigo\n'])
  })

  it('offers no chord inside a literal block, read over the whole chart (Sol R8)', async () => {
    const chart = '{key: G}\n{start_of_textblock}\n[Guitar solo]\n{end_of_textblock}\n[G]Hola'
    const popup = open(chart)
    const view = popup.editor.view
    const literal = chart.indexOf('[Guitar') + 2
    expect(inLiteral(view.state, literal)).toBe(true)
    expect(inLiteral(view.state, chart.indexOf('[G]Hola') + 1)).toBe(false)
    // A literal line after a stray break, as highlighting reads it.
    const mixed = open('{start_of_tab}\rx [G\n{end_of_tab}')
    expect(inLiteral(mixed.editor.view.state, '{start_of_tab}\rx [G'.length)).toBe(true)
    popup.editor.view.focus()
    popup.at(literal)
    startCompletion(view)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(currentCompletions(view.state)).toEqual([])
    expect(popup.text()).toBe(chart)
  })

  it('a suggestion whose place stopped being a chord applies nothing (Sol R8)', async () => {
    const popup = open('[G')
    const view = popup.editor.view
    view.focus()
    popup.at(2)
    expect(startCompletion(view)).toBe(true)
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).map((item) => item.label)).toContain('G')
    })
    const option = currentCompletions(view.state).find((item) => item.label === 'G')
    if (option === undefined || typeof option.apply !== 'function') throw new Error('no option')
    // The line is now inside a text block, as another change made it.
    const literal = '{start_of_textblock}\n[G\n{end_of_textblock}'
    popup.editor.replace(literal, null)
    const start = '{start_of_textblock}\n['.length
    option.apply(view, option, start, start + 1)
    expect(popup.text()).toBe(literal)
    // Where it still is a chord being typed, it applies.
    popup.editor.replace('[G', null)
    option.apply(view, option, 1, 2)
    expect(popup.text()).toBe('[G]')
  })

  it('accepting inside a padded chord replaces all of it, and a new chord still closes (Sol R6)', async () => {
    const accept = async (text: string, at: number): Promise<string> => {
      const popup = open(text)
      popup.editor.view.focus()
      popup.at(at)
      expect(startCompletion(popup.editor.view)).toBe(true)
      await vi.waitFor(() => {
        expect(currentCompletions(popup.editor.view.state).map((item) => item.label)).toContain('G')
      })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(acceptCompletion(popup.editor.view)).toBe(true)
      const result = popup.text()
      popup.editor.destroy()
      return result
    }
    expect(await accept('[G7 ]Hola', 2)).toBe('[G]Hola')
    expect(await accept('[G Hola [C]la', 2)).toBe('[G] Hola [C]la')
    // An unfinished chord later on the line leaves this one's `]` alone (Sol, Opus R7).
    expect(await accept('[G7]Hola [C', 2)).toBe('[G]Hola [C')
  })

  it('lint marks the issue’s own text in a mixed-ending chart (§18 AM10)', () => {
    const text = 'one\ntwo\r\nthree\r{key: Q}\nend'
    const harness = open(text)
    const view = harness.editor.view
    const found = diagnosticsOf(view.state, harness.editor.eol)
    expect(found).toHaveLength(1)
    const [diagnostic] = found
    if (diagnostic === undefined) return
    expect(view.state.sliceDoc(diagnostic.from, diagnostic.to)).toBe('Q')
    expect(view.state.sliceDoc(diagnostic.from - 6, diagnostic.from)).toBe('{key: ')
    expect(diagnostic.severity).toBe('warning')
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
    // Only a `[` the lexer reads as a chord (Sol R7): never escaped, in a comment, in a
    // directive, or inside a bracket left open before it.
    expect(openChordAt('Hola \\[G')).toBeNull()
    expect(openChordAt('Hola # [G')).toBeNull()
    expect(openChordAt('{c: [G')).toBeNull()
    expect(openChordAt('[C Hola [G')).toBeNull()
    expect(openChordAt('Hola \\# [G')).toEqual({ start: 9, prefix: 'G' })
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

  it('insertSnippet wraps mixed line endings untouched and keeps leading UTF-8 BOM outside the wrap', () => {
    const mixed = open('{title: Mixed}\na\r\nb\nc')
    const start = '{title: Mixed}\n'.length
    const end = '{title: Mixed}\na\r\nb\nc'.length
    mixed.editor.view.dispatch({
      selection: EditorSelection.range(
        toPos(mixed.editor.view.state.doc, start, mixed.editor.eol),
        toPos(mixed.editor.view.state.doc, end, mixed.editor.eol),
      ),
    })
    mixed.editor.insertSnippet('[', ']')
    expect(mixed.text()).toBe('{title: Mixed}\n[a\r\nb\nc]')
    expect(cursorOffset(mixed.editor)).toBe('{title: Mixed}\n[a\r\nb\nc]'.length)

    const bom = open('\uFEFFAmazing Grace')
    bom.editor.view.dispatch({
      selection: EditorSelection.range(0, bom.editor.view.state.doc.length),
    })
    bom.editor.insertSnippet('[', ']')
    expect(bom.text()).toBe('\uFEFF[Amazing Grace]')
  })
})
