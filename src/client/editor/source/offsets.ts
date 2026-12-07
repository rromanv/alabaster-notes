import { Annotation, EditorState, Transaction, type Text } from '@codemirror/state'

import { splitLines } from '@/music'

/**
 * Source mode's positions and line endings (B3 PLAN.md §4.2, §18 AM3). CodeMirror's separator is
 * the chart's own line ending and counts as one position; every other terminator in a mixed chart
 * stays in its line as ordinary characters. The text is always read with `sliceDoc()`, and every
 * position the editor shares with the rest of the app goes through these maps.
 */
export function toOffset(doc: Text, pos: number, eol: string): number {
  return pos + (doc.lineAt(pos).number - 1) * (eol.length - 1)
}

/** The CodeMirror position of a source offset; an offset inside a `\r\n` separator is its start. */
export function toPos(doc: Text, offset: number, eol: string): number {
  if (eol.length === 1) return Math.max(0, Math.min(offset, doc.length))
  let low = 1
  let high = doc.lines
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (doc.line(middle).from + (middle - 1) * (eol.length - 1) <= offset) low = middle
    else high = middle - 1
  }
  const line = doc.line(low)
  const start = line.from + (low - 1) * (eol.length - 1)
  return Math.min(line.to, line.from + Math.max(0, offset - start))
}

/** A change made by the session (undo, sections, another window): left exactly as it is. */
export const sessionChange = Annotation.define<boolean>()

function charBefore(doc: Text, pos: number, eol: string): string {
  if (pos <= 0) return ''
  return doc.sliceString(pos - 1, pos, eol).slice(-1)
}

function charAt(doc: Text, pos: number, eol: string): string {
  if (pos >= doc.length) return ''
  return doc.sliceString(pos, pos + 1, eol).charAt(0)
}

function sameMultiset(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const a = [...left].sort()
  const b = [...right].sort()
  return a.every((entry, index) => entry === b[index])
}

/**
 * The typing rules (§18 AM3): typed and pasted line breaks take the chart's ending; an insertion
 * between a stray `\r` and a `\n` separator (or a `\r` separator and a stray `\n`) moves out of
 * the pair; and a deletion that would take half of a `\r\n` pair takes all of it. Nothing else
 * about the change is touched.
 */
export function lineEndingFilter(eol: string, onRefuse: () => void = () => undefined) {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.annotation(sessionChange) === true) return tr
    const userEvent = tr.annotation(Transaction.userEvent)
    if (userEvent === undefined) return tr
    const doc = tr.startState.doc
    // Commands that relocate or duplicate existing slices (Alt-Up/Down, Shift-Alt-Up/Down,
    // Ctrl-T) already carry the chart's own terminators: never normalize them as pasted text, and
    // refuse only if the move would change any line ending (Astra R13).
    if (userEvent === 'move.line' || userEvent === 'move.character') {
      const before = splitLines(doc.sliceString(0, doc.length, eol))
      const after = splitLines(tr.newDoc.sliceString(0, tr.newDoc.length, eol))
      const ok =
        sameMultiset(
          before.map((line) => line.terminator),
          after.map((line) => line.terminator),
        ) &&
        (userEvent === 'move.character' ||
          sameMultiset(
            before.map((line) => line.text),
            after.map((line) => line.text),
          ))
      if (ok) return tr
      onRefuse()
      return []
    }
    if (userEvent === 'input.copyline') {
      const specs: { from: number; to: number; insert: string }[] = []
      const check = { adjusted: false, refused: false }
      const splitAt = (pos: number): boolean =>
        charBefore(doc, pos, eol) === '\r' && charAt(doc, pos, eol) === '\n'
      tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        const raw = inserted.sliceString(0, inserted.length, eol)
        let insert = raw
        // CodeMirror's `copyLine` stringifies selected lines with `\n` separators; when `eol` is
        // `\r\n` or `\r`, re-slice the copied document span with `eol` so uniform separators stay
        // exact while any embedded mixed terminators stay verbatim (Astra, Neon R14).
        if (eol !== '\n' && from === to) {
          if (raw.startsWith(eol)) {
            const copied = raw.slice(eol.length)
            const start = from - copied.length
            if (start >= 0 && doc.slice(start, from).toString() === copied) {
              insert = eol + doc.sliceString(start, from, eol)
              if (insert !== raw) check.adjusted = true
            }
          } else if (raw.endsWith(eol)) {
            const copied = raw.slice(0, raw.length - eol.length)
            const end = from + copied.length
            if (end <= doc.length && doc.slice(from, end).toString() === copied) {
              insert = doc.sliceString(from, end, eol) + eol
              if (insert !== raw) check.adjusted = true
            }
          }
        }
        const before = charBefore(doc, from, eol)
        const after = charAt(doc, to, eol)
        const keepsPair =
          before === '\r' && after === '\n' && insert.startsWith('\n') && insert.endsWith('\r')
        if (
          !keepsPair &&
          (splitAt(from) ||
            (before === '\r' && insert.startsWith('\n')) ||
            (insert.endsWith('\r') && after === '\n'))
        ) {
          check.refused = true
        }
        specs.push({ from, to, insert })
      })
      if (check.refused) {
        onRefuse()
        return []
      }
      const beforeEnds = new Set<string>(
        splitLines(doc.sliceString(0, doc.length, eol)).map((l) => l.terminator),
      )
      beforeEnds.add(eol)
      if (check.adjusted) {
        const changes = tr.startState.changes(specs)
        const nextDoc = changes.apply(doc)
        if (
          splitLines(nextDoc.sliceString(0, nextDoc.length, eol)).some(
            (line) => !beforeEnds.has(line.terminator),
          )
        ) {
          onRefuse()
          return []
        }
        return {
          changes,
          selection: tr.startState.selection.map(changes, tr.selection ? 1 : -1),
          scrollIntoView: true,
          annotations: Transaction.userEvent.of(userEvent),
        }
      }
      // Verify `copyLine` did not accidentally join an internal `\r` with an inserted `\n`
      // (for example, duplicating a trailing-CR line downward in an LF chart, Opus R14).
      const afterLines = splitLines(tr.newDoc.sliceString(0, tr.newDoc.length, eol))
      if (afterLines.some((line) => !beforeEnds.has(line.terminator))) {
        onRefuse()
        return []
      }
      return tr
    }
    const specs: { from: number; to: number; insert: string }[] = []
    const changed = { adjusted: false, refused: false }
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      let from = fromA
      let to = toA
      const raw = inserted.sliceString(0, inserted.length, eol)
      let insert = raw.replace(/\r\n|\r|\n/g, eol)
      if (insert !== raw) changed.adjusted = true
      const splitAt = (pos: number): boolean =>
        charBefore(doc, pos, eol) === '\r' && charAt(doc, pos, eol) === '\n'
      if (from === to && insert !== '' && splitAt(from)) {
        // The cursor sits inside a `\r\n` pair that CodeMirror shows as a character and a break.
        const step = eol === '\r' ? 1 : -1
        from += step
        to += step
        changed.adjusted = true
      } else if (from !== to) {
        if (splitAt(from)) {
          from -= 1
          changed.adjusted = true
        }
        if (splitAt(to)) {
          to += 1
          changed.adjusted = true
        }
      }
      // No edit joins a stray `\r` and a `\n` across its edges into one `\r\n` (Sol R1–R3). In an
      // LF chart, new breaks go before the stray `\r`s they follow, which then end the empty lines
      // they make; a `\r` left at the end of the new text goes after the `\n`s it would meet, the
      // same way (a CR chart's own breaks before a stray `\n` too). What can't be kept apart, as a
      // deletion that would leave the two side by side, is refused with a hint.
      if (insert.startsWith('\n') && charBefore(doc, from, eol) === '\r') {
        let strays = ''
        while (charBefore(doc, from, eol) === '\r') {
          from -= 1
          strays += '\r'
        }
        const breaks = /^\n+/.exec(insert)?.[0] ?? ''
        insert = breaks + strays + insert.slice(breaks.length)
        changed.adjusted = true
      }
      if (insert.endsWith('\r') && charAt(doc, to, eol) === '\n') {
        let feeds = ''
        while (charAt(doc, to, eol) === '\n') {
          to += 1
          feeds += '\n'
        }
        const returns = /\r+$/.exec(insert)?.[0] ?? ''
        insert = insert.slice(0, insert.length - returns.length) + feeds + returns
        changed.adjusted = true
      }
      const first = insert === '' ? charAt(doc, to, eol) : insert.charAt(0)
      const last = insert === '' ? charBefore(doc, from, eol) : insert.charAt(insert.length - 1)
      if (
        (from !== to || insert !== '') &&
        ((charBefore(doc, from, eol) === '\r' && first === '\n') ||
          (last === '\r' && charAt(doc, to, eol) === '\n'))
      ) {
        changed.refused = true
      }
      specs.push({ from, to, insert })
    })
    if (changed.refused) {
      onRefuse()
      return []
    }
    if (!changed.adjusted) return tr
    const changes = tr.startState.changes(specs)
    const last = specs[specs.length - 1]
    const anchor = last === undefined ? 0 : changes.mapPos(last.to, 1)
    return {
      changes,
      selection: { anchor },
      scrollIntoView: true,
      annotations: Transaction.userEvent.of(userEvent),
    }
  })
}
