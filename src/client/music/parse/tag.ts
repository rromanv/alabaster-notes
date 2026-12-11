import { readDirective } from '../source/lexer'

/**
 * The tag grammar (B1.1 PLAN.md §3.2, §12 AM6, AM7, AM13). It reproduces how charts read before
 * B1.1, apart from the listed differences (§3.6): every `Object.prototype` name reads normally
 * (D1); `{meta}` and an attribute-only `meta` are invalid (D2); a backslash before any character
 * is kept as written (D6); an attribute-shaped tail that doesn't fit is the value (D7); a `meta`
 * directive without a readable inner name is invalid (D8). Imported by `line-view.ts` and
 * `parse-chart.ts` only, so it never reaches the entry chunk through `@/music/light`.
 */

export interface TagView {
  /** The name after the short forms below (`soc` → `start_of_chorus`), case kept. */
  readonly name: string
  /** The name as written, without its selector; for `{meta: name value}`, the inner name. */
  readonly originalName: string
  readonly selector: string | null
  /** Attribute pairs (`label="Verse 2"`), with a null prototype. */
  readonly attributes: Readonly<Record<string, string>>
}

/** Short forms, matched case-sensitively as written. `normaliseName` finishes the job. */
const SHORT_FORMS: ReadonlyMap<string, string> = new Map([
  ['t', 'title'],
  ['st', 'subtitle'],
  ['c', 'comment'],
  ['cf', 'chordfont'],
  ['cs', 'chordsize'],
  ['tf', 'textfont'],
  ['ts', 'textsize'],
  ['nk', 'new_key'],
  ['soc', 'start_of_chorus'],
  ['eoc', 'end_of_chorus'],
  ['sov', 'start_of_verse'],
  ['eov', 'end_of_verse'],
  ['sob', 'start_of_bridge'],
  ['eob', 'end_of_bridge'],
  ['soh', 'start_of_harmony'],
  ['eoh', 'end_of_harmony'],
  ['sot', 'start_of_tab'],
  ['eot', 'end_of_tab'],
  ['sog', 'start_of_grid'],
  ['eog', 'end_of_grid'],
  ['sop', 'start_of_part'],
  ['p', 'start_of_part'],
  ['eop', 'end_of_part'],
  ['ep', 'end_of_part'],
])

export function expandShortForm(name: string): string {
  return SHORT_FORMS.get(name) ?? name
}

const HEAD = /^[ \t]*([A-Za-z_]+)(?:-([A-Za-z0-9_-]*))?(!)?/
const FIRST_ATTRIBUTE = /^[ \t]+[A-Za-z_-]+[ \t]*=[ \t]*"/
const ATTRIBUTE = /[ \t]+([A-Za-z_-]+)[ \t]*=[ \t]*"/y
const TRAILING_SPACE = /[ \t]*$/y

export interface TagHead {
  readonly name: string
  readonly selector: string | null
  /** Everything after the name, selector and `!`. */
  readonly rest: string
}

/** The name, selector and the text after them, or `null` when the name part is invalid. */
export function readHead(inner: string): TagHead | null {
  const match = HEAD.exec(inner)
  if (match === null) return null
  const [whole, name = '', selector, negated] = match
  if (selector === '') return null
  if (negated !== undefined && selector === undefined) return null
  const rest = inner.slice(whole.length)
  // After the name: the end, whitespace, or a colon (optionally after whitespace).
  if (rest !== '' && !/^[ \t:]/.test(rest)) return null
  return { name, selector: selector ?? null, rest }
}

/** Per-line facts computed once, so repeated directives on one line stay linear. */
interface LineFacts {
  readonly text: string
  /** Each `%{` start mapped to the end of its span as a quoted attribute value reads it. */
  readonly spans: ReadonlyMap<number, number>
  /** The last `}` that isn't escaped. */
  readonly lastClose: number
}
// Two slots: a line and the directive tail being read from it, which alternate.
let facts: LineFacts = { text: '', spans: new Map(), lastClose: -1 }
let previous: LineFacts = facts

function factsOf(text: string): LineFacts {
  if (facts.text === text) return facts
  if (previous.text === text) {
    ;[facts, previous] = [previous, facts]
    return facts
  }
  previous = facts
  // `%{…}` spans nest (`%{verse|%{title}}`); a bare `{` breaks every span still open.
  const spans = new Map<number, number>()
  const open: number[] = []
  let lastClose = -1
  for (let cursor = 0; cursor < text.length; cursor += 1) {
    if (text.startsWith('%{', cursor)) {
      open.push(cursor)
      cursor += 1
    } else if (text[cursor] === '{') {
      open.length = 0
    } else if (text[cursor] === '}') {
      const start = open.pop()
      if (start !== undefined) spans.set(start, cursor + 1)
    }
  }
  for (let cursor = 0; cursor < text.length; cursor += text[cursor] === '\\' ? 2 : 1) {
    if (text[cursor] === '}') lastClose = cursor
  }
  facts = { text, spans, lastClose }
  return facts
}

/**
 * The end (just past its closing quote) of the quoted attribute value starting at `from`, or -1.
 * A `}` outside a `%{…}` span ends the attempt.
 */
function quotedEnd(text: string, from: number): number {
  const { spans } = factsOf(text)
  let end = from
  while (end < text.length && text[end] !== '"') {
    const span = spans.get(end) ?? -1
    if (span !== -1) end = span
    else if (text[end] === '}') return -1
    else end += 1
  }
  return end < text.length ? end + 1 : -1
}

/** Whether the run of backslashes ending just before `at` is odd, so the quote there is escaped. */
function escapedQuote(text: string, at: number): boolean {
  let count = 0
  while (text[at - 1 - count] === '\\') count += 1
  return count % 2 === 1
}

/**
 * The tail's attribute pairs; `'value'` when the tail isn't made of pairs, so it is the value as
 * written (D7); or `'invalid'` for a pair followed directly by more text (`a="1"b="2"`, §12 AM6).
 * A closing quote after an odd run of backslashes and followed by more text (`label="a\"b"`)
 * doesn't fit (D7).
 */
function readAttributes(tail: string): Record<string, string> | 'value' | 'invalid' {
  if (!FIRST_ATTRIBUTE.test(tail)) return 'value'
  const attributes: Record<string, string> = Object.create(null) as Record<string, string>
  // Spans are read with the directive's own `}`, as on the line: one it closes runs past the tail.
  const closed = `${tail}}`
  let cursor = 0
  for (;;) {
    TRAILING_SPACE.lastIndex = cursor
    if (TRAILING_SPACE.test(tail)) return attributes
    ATTRIBUTE.lastIndex = cursor
    const pair = ATTRIBUTE.exec(tail)
    if (pair === null) return 'value'
    const start = ATTRIBUTE.lastIndex
    const end = quotedEnd(closed, start)
    if (end === -1 || end > tail.length) return 'value'
    const next = tail[end]
    if (next !== undefined && next !== ' ' && next !== '\t') {
      return escapedQuote(tail, end - 1) ? 'value' : 'invalid'
    }
    // A `__proto__` key is dropped, as it was before B1.1 (§12 AM15).
    const key = pair[1] ?? ''
    if (key !== '__proto__') attributes[key] = tail.slice(start, end - 1)
    cursor = end
  }
}

/** Removes the escapes `\\`, `\{` and `\}`; any other backslash stays as written (D6). */
function unescape(text: string): string {
  return text.replace(/\\([\\{}])/g, '$1')
}

/**
 * Reads one directive's inner text (between its braces), or returns `null` when it is invalid,
 * which makes the line unreadable. Linear in the length of `inner`.
 */
export function readTag(inner: string): TagView | null {
  const head = readHead(inner)
  if (head === null) return null
  const colon = /^[ \t]*:/.exec(head.rest)
  const tail = colon === null ? head.rest : head.rest.slice(colon[0].length)
  const attributes = readAttributes(tail)
  if (attributes === 'invalid') return null
  const empty = Object.create(null) as Record<string, string>
  if (head.name !== 'meta') {
    return {
      name: expandShortForm(head.name),
      originalName: head.name,
      selector: head.selector,
      attributes: attributes === 'value' ? empty : attributes,
    }
  }
  // `{meta: name value}` (§3.2, AM6): attribute pairs or an empty value are invalid (D2).
  if (attributes !== 'value') return null
  const value = unescape(tail).trim()
  if (value === '') return null
  // Without a selector, the inner name must be one `readDirective` can read (D8).
  if (head.selector === null && readDirective(inner, 0).metaName === null) return null
  // Only spaces and tabs come before the inner name; after any other whitespace it reads as
  // blank, as before B1.1 (the builder still takes the name from the lexer).
  const innerName = /^[ \t]*(\S+)/.exec(unescape(tail))?.[1] ?? ''
  return {
    name: expandShortForm(innerName),
    originalName: innerName,
    selector: head.selector,
    attributes: empty,
  }
}

const BRANCH_ESCAPES = ' #%[\\]{|}'
const BRANCH_EXCLUDED = '|[]\\{}%#\r\n\t'

/**
 * The end of every `%{…}` meta expression in `text`, by its start (index just past its `}`, or
 * -1 when the text there isn't a valid one). Valid forms: `%{name}`, `%{name=value}`, and either
 * with one or two `|`-separated branches, which may nest further expressions. Read from right to
 * left, so a nested expression is always known before the one around it: linear, and no
 * recursion however deep the nesting.
 */
export function metaExpressions(text: string): ReadonlyMap<number, number> {
  const ends = new Map<number, number>()
  for (let start = text.lastIndexOf('%{'); start !== -1;) {
    ends.set(start, scanMetaExpression(text, start, ends))
    start = start === 0 ? -1 : text.lastIndexOf('%{', start - 1)
  }
  return ends
}

function scanMetaExpression(
  text: string,
  start: number,
  ends: ReadonlyMap<number, number>,
): number {
  let cursor = start + 2
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
  while (cursor < text.length && /[A-Za-z0-9_-]/.test(text[cursor] ?? '')) cursor += 1
  // A run of branch characters; `nested` allows `%{…}` inside. Returns the end, or -1 if empty.
  const run = (from: number, nested: boolean): number => {
    let at = from
    while (at < text.length) {
      const char = text[at] ?? ''
      if (char === '\\') {
        if (!BRANCH_ESCAPES.includes(text[at + 1] ?? '\n')) return -1
        at += 2
      } else if (char === '%' && nested && text[at + 1] === '{') {
        const end = ends.get(at) ?? -1
        if (end === -1) return -1
        at = end
      } else if (char === ' ' || char === '\t' || !BRANCH_EXCLUDED.includes(char)) {
        at += 1
      } else {
        break
      }
    }
    // A run of spaces or tabs alone isn't a branch, as before B1.1 (`%{a| }`).
    return at > from && !/^[ \t]*$/.test(text.slice(from, at)) ? at : -1
  }
  if (text[cursor] === '=') {
    cursor = run(cursor + 1, false)
    if (cursor === -1) return -1
  }
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
  for (let branch = 0; branch < 2 && text[cursor] === '|'; branch += 1) {
    cursor = run(cursor + 1, true)
    if (cursor === -1) return -1
  }
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
  return text[cursor] === '}' ? cursor + 1 : -1
}

const ATTRIBUTE_HEAD = /\{[ \t]*[A-Za-z_]+(?:-[A-Za-z0-9_-]+)?!?(?:[ \t]*:)?/y
const ATTRIBUTE_CLOSE = /[ \t]*\}/y

/**
 * The end of a directive made of a name and attribute pairs (`{sov label="%{x}"}`), whose quoted
 * values may hold `}` inside `%{…}`, or -1 when it isn't one.
 */
function attributeTagEnd(text: string, start: number): number {
  ATTRIBUTE_HEAD.lastIndex = start
  if (!ATTRIBUTE_HEAD.test(text)) return -1
  let cursor = ATTRIBUTE_HEAD.lastIndex
  let pairs = 0
  for (;;) {
    ATTRIBUTE_CLOSE.lastIndex = cursor
    if (pairs > 0 && ATTRIBUTE_CLOSE.test(text)) return ATTRIBUTE_CLOSE.lastIndex
    ATTRIBUTE.lastIndex = cursor
    if (ATTRIBUTE.exec(text) === null) return -1
    const end = quotedEnd(text, ATTRIBUTE.lastIndex)
    if (end === -1) return -1
    pairs += 1
    cursor = end
  }
}

/**
 * The end of the directive whose `{` is at `start` (index just past its `}`), or -1 when it is
 * never closed. A directive of attribute pairs ends after its last pair; any other ends at the
 * first `}` that isn't escaped or inside a `%{…}` meta expression. A meta expression counts as one
 * piece only when a later `}` can still close the directive; otherwise its own `}` does (as
 * before B1.1: `{title: ol%{feo}` is the title `ol%{feo`).
 */
export function tagEnd(
  text: string,
  start: number,
  expressions: ReadonlyMap<number, number> = metaExpressions(text),
): number {
  const attributes = attributeTagEnd(text, start)
  if (attributes !== -1) return attributes
  const { lastClose } = factsOf(text)
  let cursor = start + 1
  while (cursor < text.length) {
    const char = text[cursor]
    if (char === '\\') {
      cursor += 2
    } else if (char === '}') {
      return cursor + 1
    } else {
      const expression = char === '%' ? (expressions.get(cursor) ?? -1) : -1
      cursor = expression !== -1 && lastClose >= expression ? expression : cursor + 1
    }
  }
  return -1
}
