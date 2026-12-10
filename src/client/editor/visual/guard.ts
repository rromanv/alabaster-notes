import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'

import { lexLine, MAX_CHART_CHARS, parseChart, splitLines } from '@/music'

import { APP, PASTE } from './meta'
import { blockText, docText, effectiveEol, lyricText } from './serialize'

/**
 * What typing can't do (B3 PLAN.md §3.4, §18 AM4, AM6). Every user transaction must leave each
 * touched lyric line reading back as exactly its text and chords, every locked line that was
 * there still there (same key, text and order), and the line breaks around the change reading
 * back as the same lines. Anything else is refused, and the reason is reported for a hint.
 */
export type Refusal = 'syntax' | 'locked' | 'lineEnding' | 'tooLong'

type Run = readonly [kind: 't' | 'c' | 'a', value: string]

function nodeRuns(node: PMNode): Run[] | null {
  const runs: Run[] = []
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index)
    if (child.isText) {
      const last = runs.at(-1)
      const text = child.text ?? ''
      if (last?.[0] === 't') runs[runs.length - 1] = ['t', last[1] + text]
      else runs.push(['t', text])
      continue
    }
    const inner = String(child.attrs.inner)
    // An empty chord (`[ ]`) or cue (`[*]`) isn't read as one.
    if (inner.startsWith('*')) {
      if (inner.length === 1) return null
      runs.push(['a', inner.slice(1)])
    } else {
      if (inner.trim() === '') return null
      runs.push(['c', inner.trim()])
    }
  }
  return runs
}

/** A lyric line reads back, to the lexer and the parser, as exactly its text and chords. */
export function lyricReadsBack(node: PMNode): boolean {
  const expected = nodeRuns(node)
  if (expected === null) return false
  const text = lyricText(node)
  const tokens = lexLine(text)
  if (tokens === null) return false
  const read: Run[] = []
  for (const token of tokens) {
    if (token.kind === 'text') read.push(['t', token.text])
    else if (token.kind === 'chord') read.push(['c', token.raw])
    else if (token.kind === 'annotation') read.push(['a', token.text])
    else return false
  }
  if (JSON.stringify(read) !== JSON.stringify(expected)) return false
  if (!/[[\\%]/.test(text)) return true
  // The parser too: one line, read on its own, is a lyric line with the same chords and cues.
  const parsed = parseChart(text)
  const line = parsed.chartLines[0]
  if (parsed.mode !== 'structured' || line === undefined) return false
  if (line.kind === 'blank') return expected.every((run) => run[0] === 't')
  if (line.kind !== 'lyrics') return false
  const marks = line.tokens.flatMap((token): string[] => {
    if (token.kind === 'chord') return [`c:${token.chord.raw}`]
    if (token.kind === 'annotation') return [`a:${token.text}`]
    if (token.kind === 'directive' || token.kind === 'comment') return ['!']
    return []
  })
  const wanted = expected.flatMap((run) => (run[0] === 't' ? [] : [`${run[0]}:${run[1]}`]))
  return JSON.stringify(marks) === JSON.stringify(wanted)
}

/** The blocks a transaction replaced: before `[from, oldEnd)`, after `[from, newEnd)`. */
export function touchedRange(
  before: PMNode,
  after: PMNode,
): { from: number; oldEnd: number; newEnd: number } {
  let from = 0
  while (
    from < before.childCount &&
    from < after.childCount &&
    before.child(from) === after.child(from)
  ) {
    from += 1
  }
  let tail = 0
  while (
    tail < before.childCount - from &&
    tail < after.childCount - from &&
    before.child(before.childCount - 1 - tail) === after.child(after.childCount - 1 - tail)
  ) {
    tail += 1
  }
  return { from, oldEnd: before.childCount - tail, newEnd: after.childCount - tail }
}

function keptIn(doc: PMNode, from: number, to: number): { key: string; raw: string }[] {
  const out: { key: string; raw: string }[] = []
  for (let index = from; index < to; index += 1) {
    const node = doc.child(index)
    if (node.type.name === 'kept')
      out.push({ key: String(node.attrs.key), raw: String(node.attrs.raw) })
  }
  return out
}

/** The source lines blocks `[from, to]` stand for, and what their text reads back as. */
function linesReadBack(doc: PMNode, from: number, to: number): boolean {
  let text = ''
  const expected: string[] = []
  for (let index = from; index <= to; index += 1) {
    const node = doc.child(index)
    const body = blockText(node)
    text += body + (index < to ? effectiveEol(doc, index) : '')
    if (node.type.name === 'kept') expected.push(...splitLines(body).map((line) => line.text))
    else expected.push(body)
  }
  const read = splitLines(text).map((line) => line.text)
  return JSON.stringify(read) === JSON.stringify(expected)
}

export function checkTransaction(tr: Transaction): Refusal | null {
  const before = tr.before
  const after = tr.doc
  // Past the chart limit the text has no Visual form any more (Sol R3): growing past it is refused.
  const length = docText(after).length
  if (length > MAX_CHART_CHARS && length > docText(before).length) return 'tooLong'
  const { from, oldEnd, newEnd } = touchedRange(before, after)
  // Locked lines (§18 AM6): every one that was there is still there, in order, unchanged.
  const was = keptIn(before, from, oldEnd)
  const now = keptIn(after, from, newEnd)
  let cursor = 0
  for (const entry of was) {
    const at = now.findIndex((candidate, index) => index >= cursor && candidate.key === entry.key)
    if (at === -1 || now[at]?.raw !== entry.raw) return 'locked'
    cursor = at + 1
  }
  const known = new Set(was.map((entry) => entry.key))
  if (tr.getMeta(PASTE) !== true && now.some((entry) => !known.has(entry.key))) return 'locked'
  for (let index = from; index < newEnd; index += 1) {
    const node = after.child(index)
    if (node.type.name === 'lyric' && !lyricReadsBack(node)) return 'syntax'
  }
  // A literal block still open at the end takes every line after it: nothing may follow it.
  for (let index = 0; index < after.childCount - 1; index += 1) {
    if (after.child(index).attrs.unclosed === true) return 'locked'
  }
  // Line breaks around the change, one neighbour each side (§18 AM4).
  if (after.childCount > 0) {
    const first = Math.max(0, from - 1)
    const last = Math.min(after.childCount - 1, newEnd)
    if (!linesReadBack(after, first, last)) return 'lineEnding'
  }
  return null
}

export interface GuardOptions {
  onRefuse: (reason: Refusal, role: string | null) => void
}

/** The role of the locked line a refused transaction would have touched, for its hint. */
function lockedRole(tr: Transaction): string | null {
  const { from, oldEnd } = touchedRange(tr.before, tr.doc)
  for (let index = from; index < oldEnd; index += 1) {
    const node = tr.before.child(index)
    if (node.type.name === 'kept') {
      if (
        node.attrs.role === 'note' &&
        typeof node.attrs.label === 'string' &&
        node.attrs.label !== ''
      ) {
        return 'sectionStart'
      }
      return String(node.attrs.role)
    }
  }
  return null
}

export const Guard = Extension.create<GuardOptions>({
  name: 'chartGuard',
  addOptions() {
    return { onRefuse: () => undefined }
  },
  addProseMirrorPlugins() {
    const options = this.options
    return [
      new Plugin({
        key: new PluginKey('chartGuard'),
        filterTransaction(tr) {
          if (!tr.docChanged || tr.getMeta(APP) === true) return true
          const refusal = checkTransaction(tr)
          if (refusal === null) return true
          options.onRefuse(refusal, refusal === 'locked' ? lockedRole(tr) : null)
          return false
        },
      }),
    ]
  },
})
