import { RangeSetBuilder, type Text } from '@codemirror/state'
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view'

import { lexLine, literalLines } from '@/music'

/**
 * ChordPro highlighting (B3 PLAN.md §4.3), read with B1's own lexer so it marks exactly what the
 * parser reads. A CodeMirror line can hold several source lines in a mixed-ending chart; each is
 * lexed on its own, so a `[` never pairs with a `]` on another line.
 */
export interface Mark {
  readonly from: number
  readonly to: number
  readonly className: string
}

const META = /%\{[^}]*\}/g

/** Marks for one source line, relative to its start. */
export function highlightSegment(text: string, literal: boolean): Mark[] {
  if (text === '') return []
  if (literal) return [{ from: 0, to: text.length, className: 'cm-cp-literal' }]
  const tokens = lexLine(text)
  if (tokens === null) return [{ from: 0, to: text.length, className: 'cm-cp-unreadable' }]
  const marks: Mark[] = []
  for (const token of tokens) {
    switch (token.kind) {
      case 'chord':
        marks.push({ from: token.start, to: token.end, className: 'cm-cp-chord' })
        break
      case 'annotation':
        marks.push({ from: token.start, to: token.end, className: 'cm-cp-cue' })
        break
      case 'directive':
        marks.push({ from: token.start, to: token.end, className: 'cm-cp-directive' })
        break
      case 'comment':
        marks.push({ from: token.start, to: token.end, className: 'cm-cp-comment' })
        break
      case 'text':
        for (const match of token.text.matchAll(META)) {
          const start = token.start + match.index
          marks.push({ from: start, to: start + match[0].length, className: 'cm-cp-meta' })
        }
        break
    }
  }
  return marks
}

const BREAK = /\r\n|\r|\n/g

/** A CodeMirror line's source lines: where each starts in the line, and its text. */
export function segmentsOf(lineText: string): { start: number; text: string }[] {
  const segments: { start: number; text: string }[] = []
  let start = 0
  for (const match of lineText.matchAll(BREAK)) {
    segments.push({ start, text: lineText.slice(start, match.index) })
    start = match.index + match[0].length
  }
  segments.push({ start, text: lineText.slice(start) })
  return segments
}

interface LineMap {
  /** The source line each CodeMirror line starts on (index = line number − 1). */
  readonly first: number[]
  readonly literal: ReadonlySet<number>
}

function lineMap(doc: Text): LineMap {
  const first: number[] = []
  const texts: string[] = []
  for (let number = 1; number <= doc.lines; number += 1) {
    first.push(texts.length)
    for (const segment of segmentsOf(doc.line(number).text)) texts.push(segment.text)
  }
  return { first, literal: literalLines(texts).lines }
}

const cache = new Map<string, Decoration>()
function mark(className: string): Decoration {
  let decoration = cache.get(className)
  if (decoration === undefined) {
    decoration = Decoration.mark({ class: className })
    cache.set(className, decoration)
  }
  return decoration
}

function decorate(view: EditorView, map: LineMap): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos)
      let sourceLine = map.first[line.number - 1] ?? 0
      for (const segment of segmentsOf(line.text)) {
        for (const entry of highlightSegment(segment.text, map.literal.has(sourceLine))) {
          builder.add(
            line.from + segment.start + entry.from,
            line.from + segment.start + entry.to,
            mark(entry.className),
          )
        }
        sourceLine += 1
      }
      pos = line.to + 1
    }
  }
  return builder.finish()
}

export const chordProHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    map: LineMap
    constructor(view: EditorView) {
      this.map = lineMap(view.state.doc)
      this.decorations = decorate(view, this.map)
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.map = lineMap(update.state.doc)
      if (update.docChanged || update.viewportChanged) {
        this.decorations = decorate(update.view, this.map)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)
