import { MAX_CHART_CHARS } from '../limits'
import type { SourceLine } from '../types'

import {
  lastHeaderLine,
  scanSource,
  type FieldDirective,
  type HeaderField,
  type Scan,
} from './header'

/**
 * Edits a chart's metadata directives in place (B2 PLAN.md §3.3, §17 AM11). Only the value span
 * of the directive being edited changes; every other byte stays as written. List fields
 * (`artist`, `composer`) are edited by index; `key` edits the first key event only, so later key
 * changes are never touched.
 */
export type EditableField = Exclude<HeaderField, 'subtitle' | 'lyricist'>

export const LIST_FIELDS = new Set<EditableField>(['artist', 'composer'])

export type DirectiveOp =
  | { readonly set: string | null }
  | { readonly setAt: number; readonly value: string }
  | { readonly removeAt: number }
  | { readonly add: string }

export interface DirectiveChange {
  readonly field: EditableField
  readonly op: DirectiveOp
}

export type UpdateResult =
  | { readonly ok: true; readonly source: string }
  | { readonly ok: false; readonly reason: 'invalidValue' | 'noSuchEntry' | 'tooLong' }

/** Values that can't be written into a directive without breaking it. */
export function isWritableValue(value: string): boolean {
  return !/[{}\r\n]/.test(value)
}

interface Edit {
  readonly line: number
  readonly start: number
  readonly end: number
  readonly text: string
}

function occurrences(scan: Scan, field: EditableField): FieldDirective[] {
  return scan.fields.filter((entry) => entry.field === field)
}

function terminatorOf(lines: readonly SourceLine[]): string {
  return lines.find((line) => line.terminator !== '')?.terminator ?? '\n'
}

function directiveText(field: EditableField, value: string): string {
  return field === 'language' ? `{meta: language ${value}}` : `{${field}: ${value}}`
}

/** Replaces a directive's value; an empty `{key}` or `{key:}` gains the separator it lacks. */
function replaceValue(scan: Scan, entry: FieldDirective, value: string): Edit {
  if (entry.value !== '') {
    return { line: entry.line, start: entry.valueStart, end: entry.valueEnd, text: value }
  }
  const text = scan.lines[entry.line]?.line.text ?? ''
  const inner = text.slice(entry.start + 1, entry.end - 1).trimEnd()
  const separator = inner.endsWith(':') || entry.viaMeta ? ' ' : ': '
  return {
    line: entry.line,
    start: entry.start + 1,
    end: entry.end - 1,
    text: `${inner}${separator}${value}`,
  }
}

/** Removes a directive's `{…}` span; a line left blank goes entirely, with its line ending. */
function removeEntry(scan: Scan, entry: FieldDirective): Edit {
  const scanned = scan.lines[entry.line]
  const text = scanned?.line.text ?? ''
  const rest = text.slice(scanned?.bomOffset ?? 0, entry.start) + text.slice(entry.end)
  if (rest.trim() === '' && (scanned?.bomOffset ?? 0) === 0) {
    return { line: entry.line, start: 0, end: -1, text: '' }
  }
  return { line: entry.line, start: entry.start, end: entry.end, text: '' }
}

export function updateDirectives(
  source: string,
  changes: readonly DirectiveChange[],
): UpdateResult {
  for (const { op } of changes) {
    const value = 'set' in op ? op.set : 'setAt' in op ? op.value : 'add' in op ? op.add : null
    if (value !== null && (!isWritableValue(value) || value.trim() === '')) {
      return { ok: false, reason: 'invalidValue' }
    }
  }
  let current = source
  // One change at a time, re-scanning between them, so offsets always refer to the current text.
  for (const change of changes) {
    const result = applyOne(current, change)
    if (!result.ok) return result
    current = result.source
  }
  if (current.length > MAX_CHART_CHARS) return { ok: false, reason: 'tooLong' }
  return { ok: true, source: current }
}

function applyOne(source: string, change: DirectiveChange): UpdateResult {
  const scan = scanSource(source)
  const found = occurrences(scan, change.field)
  // Indexed the way readHeader reads them: empty entries aren't shown, so they aren't counted,
  // and a single field's value is its first non-empty entry (the key is its first event).
  const shown = found.filter((entry) => entry.value !== '')
  const op = change.op
  if ('set' in op) {
    const target = change.field === 'key' ? found[0] : (shown[0] ?? found[0])
    if (op.set === null) {
      return target === undefined ? { ok: true, source } : apply(scan, removeEntry(scan, target))
    }
    const value = op.set.trim()
    return target === undefined
      ? insert(scan, change.field, value)
      : apply(scan, replaceValue(scan, target, value))
  }
  if ('add' in op) return insert(scan, change.field, op.add.trim())
  const index = 'setAt' in op ? op.setAt : op.removeAt
  const target = shown[index]
  if (target === undefined) return { ok: false, reason: 'noSuchEntry' }
  return 'setAt' in op
    ? apply(scan, replaceValue(scan, target, op.value.trim()))
    : apply(scan, removeEntry(scan, target))
}

/** Inserts after the header's last line, or at line 0 (after a leading BOM). */
function insert(scan: Scan, field: EditableField, value: string): UpdateResult {
  const lines = scan.lines.map((entry) => entry.line)
  const eol = terminatorOf(lines)
  const text = directiveText(field, value)
  const same = occurrences(scan, field)
  // A list field goes after its last entry, so the order of artists stays as written.
  const anchor =
    LIST_FIELDS.has(field) && same.length > 0 ? (same.at(-1)?.line ?? -1) : lastHeaderLine(scan)
  const pieces = lines.map((line) => line.text + line.terminator)
  if (anchor < 0) {
    const first = scan.lines[0]
    const bom = first?.bomOffset === 1 ? '\uFEFF' : ''
    pieces[0] = `${bom}${text}${eol}${(pieces[0] ?? '').slice(bom.length)}`
    return { ok: true, source: pieces.join('') }
  }
  const line = lines[anchor]
  if (line === undefined) return { ok: false, reason: 'noSuchEntry' }
  // The anchor line may be the last one, with no terminator: give it one before appending.
  pieces[anchor] =
    line.terminator === ''
      ? `${line.text}${eol}${text}`
      : `${line.text}${line.terminator}${text}${line.terminator}`
  return { ok: true, source: pieces.join('') }
}

function apply(scan: Scan, edit: Edit): UpdateResult {
  const pieces = scan.lines.map((entry) => entry.line.text + entry.line.terminator)
  const target = scan.lines[edit.line]
  if (target === undefined) return { ok: false, reason: 'noSuchEntry' }
  if (edit.end === -1) {
    // Whole-line removal. If this was the last line, drop the previous line's terminator instead.
    if (target.line.terminator === '' && edit.line > 0) {
      const previous = scan.lines[edit.line - 1]
      if (previous !== undefined) pieces[edit.line - 1] = previous.line.text
    }
    pieces[edit.line] = ''
    return { ok: true, source: pieces.join('') }
  }
  const text = target.line.text
  pieces[edit.line] =
    text.slice(0, edit.start) + edit.text + text.slice(edit.end) + target.line.terminator
  return { ok: true, source: pieces.join('') }
}
