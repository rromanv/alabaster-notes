import { inferCommentSectionKind, parseCommentSectionHeading } from '@/library/section-map'
import { parseChart, splitLines, type DirectiveRef, type ParsedChart } from '@/music'

/**
 * Section changes (B3 PLAN.md §7.2, EDT-06). Each is a pure function of the chart's text: it moves,
 * copies or removes whole lines, writes one start/end pair, or rewrites one directive's value.
 * Every result is parsed again and must have exactly the sections expected, or nothing changes.
 */
export const SECTION_KINDS = [
  'intro',
  'verse',
  'chorus',
  'bridge',
  'instrumental',
  'outro',
  'custom',
] as const

export type SectionKind = (typeof SECTION_KINDS)[number]

/** `custom` sections are written as `start_of_part` (§16 assumption 3). */
const WRITTEN: Readonly<Record<SectionKind, string>> = {
  intro: 'intro',
  verse: 'verse',
  chorus: 'chorus',
  bridge: 'bridge',
  instrumental: 'instrumental',
  outro: 'outro',
  custom: 'part',
}

export interface SectionRow {
  readonly index: number
  /** `block` for `{start_of_...}`/`{end_of_...}` pairs; `comment` for `{c: Verse 1}` headings. */
  readonly origin: 'block' | 'comment'
  /** As the parser reads it: `verse`, `chorus`, `tab`, `part`, … */
  readonly kind: string
  readonly label: string | null
  readonly startLine: number
  readonly endLine: number
  /** Its start and end lines each hold only that directive (§7.2), so it can be moved. */
  readonly whole: boolean
  /** Its name is the start directive's value, not a `label="…"` attribute. */
  readonly renamable: boolean
}

export interface SectionList {
  readonly rows: readonly SectionRow[]
  /** Sections that don't open and close in order: changes only in Source mode. */
  readonly malformed: boolean
}

export type SectionResult =
  | { readonly ok: true; readonly source: string; readonly cursorLine: number }
  | {
      readonly ok: false
      readonly reason: 'malformed' | 'boundary' | 'name' | 'attribute' | 'lineEnding'
    }

interface Line {
  readonly text: string
  readonly terminator: string
}

const BOM = '\uFEFF'

function linesOf(source: string): { bom: boolean; lines: Line[]; eol: string } {
  const bom = source.startsWith(BOM)
  const lines = splitLines(bom ? source.slice(1) : source).map(({ text, terminator }) => ({
    text,
    terminator,
  }))
  const eol = lines.find((line) => line.terminator !== '')?.terminator ?? '\n'
  return { bom, lines, eol }
}

/**
 * Joins lines again, when the text reads back as exactly those lines (Sol R3): a line ending in a
 * stray `\r` put before an empty line ending in `\n` would read as one `\r\n` break, losing a line.
 */
function joinExactly(bom: boolean, lines: readonly Line[], eol: string): string | null {
  const text = join(bom, lines, eol)
  const read = splitLines(bom ? text.slice(1) : text)
  const same =
    read.length === lines.length && read.every((line, index) => line.text === lines[index]?.text)
  return same ? text : null
}

const SPLIT: SectionResult = { ok: false, reason: 'lineEnding' }

/** Joins lines again: every line but the last ends with its own terminator (or the chart's). */
function join(bom: boolean, lines: readonly Line[], eol: string): string {
  const text = lines
    .map((line, index) =>
      index === lines.length - 1
        ? line.text
        : line.text + (line.terminator === '' ? eol : line.terminator),
    )
    .join('')
  return bom ? BOM + text : text
}

function directiveAlone(parsed: ParsedChart, line: number): boolean {
  const text = parsed.lines[line]?.text ?? ''
  const chartLine = parsed.chartLines[line]
  if (chartLine?.kind !== 'directive' || chartLine.directives.length !== 1) return false
  const directive = parsed.directives[chartLine.directives[0] ?? -1]
  if (directive === undefined) return false
  return text.slice(directive.start, directive.end) === text.trim()
}

function startDirective(parsed: ParsedChart, line: number): DirectiveRef | undefined {
  return parsed.directives.find(
    (directive) => directive.line === line && directive.kind === 'sectionStart',
  )
}

function commentHeadingAt(
  parsed: ParsedChart,
  line: number,
): { readonly directive: DirectiveRef; readonly label: string } | null {
  const chartLine = parsed.chartLines[line]
  if (
    chartLine?.kind !== 'directive' ||
    chartLine.section !== null ||
    chartLine.directives.length !== 1 ||
    !directiveAlone(parsed, line)
  ) {
    return null
  }
  const directive = parsed.directives[chartLine.directives[0] ?? -1]
  if (directive?.kind !== 'comment') return null
  const label = parseCommentSectionHeading({
    kind: 'comment',
    style: directive.commentStyle ?? 'plain',
    text: directive.value,
  })
  return label === null ? null : { directive, label }
}

export function readSections(
  source: string,
  parsed: ParsedChart = parseChart(source),
): SectionList {
  const malformed =
    parsed.mode === 'raw' ||
    parsed.issues.some(
      (issue) => issue.code === 'sectionMismatch' || issue.code === 'unclosedBlock',
    )
  const explicitStarts = new Set<number>()
  const unsorted: Omit<SectionRow, 'index'>[] = parsed.sections.map((section) => {
    explicitStarts.add(section.startLine)
    const start = startDirective(parsed, section.startLine)
    // `trim` also sets aside a leading BOM, which the parser keeps in line 0's text.
    const whole =
      section.endLine > section.startLine &&
      directiveAlone(parsed, section.startLine) &&
      directiveAlone(parsed, section.endLine)
    return {
      origin: 'block',
      kind: section.kind,
      label: section.label,
      startLine: section.startLine,
      endLine: section.endLine,
      whole,
      renamable: start !== undefined && start.attributes.label === undefined,
    }
  })

  const commentStarts = new Set<number>()
  const commentEntries: Array<{
    readonly line: number
    readonly directive: DirectiveRef
    readonly label: string
  }> = []
  for (let line = 0; line < parsed.lines.length; line += 1) {
    const match = commentHeadingAt(parsed, line)
    if (match === null) continue
    commentStarts.add(line)
    commentEntries.push({ line, ...match })
  }

  for (const entry of commentEntries) {
    let cursor = entry.line + 1
    while (cursor < parsed.lines.length) {
      if (
        explicitStarts.has(cursor) ||
        commentStarts.has(cursor) ||
        parsed.chartLines[cursor]?.section !== null
      ) {
        break
      }
      cursor += 1
    }
    let endLine = cursor - 1
    while (endLine > entry.line && parsed.chartLines[endLine]?.kind === 'blank') {
      endLine -= 1
    }
    if (endLine > entry.line) {
      unsorted.push({
        origin: 'comment',
        kind: inferCommentSectionKind(entry.label),
        label: entry.label,
        startLine: entry.line,
        endLine,
        whole: true,
        renamable: entry.directive.attributes.label === undefined,
      })
    }
  }

  unsorted.sort((a, b) => a.startLine - b.startLine)
  const rows: SectionRow[] = unsorted.map((row, index) => ({ ...row, index }))
  return { rows, malformed }
}

/** The sections a changed chart must have, as kind and label pairs. */
function shape(parsed: ParsedChart): string[] {
  return readSections(parsed.source, parsed).rows.map((row) =>
    JSON.stringify([row.kind, row.label]),
  )
}

function checked(
  before: ParsedChart,
  source: string,
  expected: (current: string[]) => string[],
  cursorLine: number,
): SectionResult {
  const after = parseChart(source)
  const ok =
    after.mode === 'structured' &&
    JSON.stringify(shape(after)) === JSON.stringify(expected(shape(before))) &&
    !after.issues.some(
      (issue) => issue.code === 'sectionMismatch' || issue.code === 'unclosedBlock',
    )
  return ok ? { ok: true, source, cursorLine } : { ok: false, reason: 'malformed' }
}

function usable(list: SectionList, index: number, needWhole: boolean): SectionResult | SectionRow {
  if (list.malformed) return { ok: false, reason: 'malformed' }
  const row = list.rows[index]
  if (row === undefined) return { ok: false, reason: 'malformed' }
  if (needWhole && !row.whole) return { ok: false, reason: 'boundary' }
  return row
}

const isRow = (value: SectionResult | SectionRow): value is SectionRow => 'startLine' in value

export function validName(name: string): boolean {
  return name.trim() !== '' && !/[{}\r\n]/.test(name)
}

/**
 * A new, empty section after the section holding `cursorLine`, else after the last section,
 * else at the end of the chart.
 */
export function addSection(
  source: string,
  kind: SectionKind,
  label: string,
  cursorLine: number | null,
): SectionResult {
  if (!validName(label)) return { ok: false, reason: 'name' }
  const parsed = parseChart(source)
  const list = readSections(source, parsed)
  if (list.malformed) return { ok: false, reason: 'malformed' }
  const { bom, lines, eol } = linesOf(source)
  const holding =
    cursorLine === null
      ? undefined
      : list.rows.find((row) => cursorLine >= row.startLine && cursorLine <= row.endLine)
  const after = holding ?? list.rows.at(-1)
  const at = after === undefined ? lines.length : after.endLine + 1
  const name = WRITTEN[kind]
  const block: Line[] = []
  const previous = lines[at - 1]
  if (previous !== undefined && previous.text.trim() !== '')
    block.push({ text: '', terminator: eol })
  const startAt = at + block.length
  block.push(
    { text: `{start_of_${name}: ${label.trim()}}`, terminator: eol },
    { text: '', terminator: eol },
    { text: `{end_of_${name}}`, terminator: eol },
  )
  const next = lines[at]
  if (next !== undefined && next.text.trim() !== '') block.push({ text: '', terminator: eol })
  const changed = [...lines.slice(0, at), ...block, ...lines.slice(at)]
  // The line that was last now has text after it.
  const result = joinExactly(bom, changed, eol)
  if (result === null) return SPLIT
  const position = after === undefined ? list.rows.length : after.index + 1
  return checked(
    parsed,
    result,
    (current) => [
      ...current.slice(0, position),
      JSON.stringify([name, label.trim()]),
      ...current.slice(position),
    ],
    startAt + 1,
  )
}

/** Rewrites only the start directive's value: `{sov: Verse 1}` → `{sov: Verse 2}`. */
export function renameSection(source: string, index: number, label: string): SectionResult {
  if (!validName(label)) return { ok: false, reason: 'name' }
  const parsed = parseChart(source)
  const list = readSections(source, parsed)
  const row = usable(list, index, false)
  if (!isRow(row)) return row
  if (!row.renamable) return { ok: false, reason: 'attribute' }
  const directive =
    row.origin === 'block'
      ? startDirective(parsed, row.startLine)
      : commentHeadingAt(parsed, row.startLine)?.directive
  const line = parsed.lines[row.startLine]
  if (directive === undefined || line === undefined) return { ok: false, reason: 'malformed' }
  const text = line.text
  const name = label.trim()
  let expectedKind = row.kind
  let expectedLabel = name
  if (row.origin === 'comment') {
    const parsedLabel = parseCommentSectionHeading({
      kind: 'comment',
      style: directive.commentStyle ?? 'plain',
      text: name,
    })
    if (parsedLabel === null) return { ok: false, reason: 'name' }
    expectedKind = inferCommentSectionKind(parsedLabel)
    expectedLabel = parsedLabel
  }
  // `{start_of_chorus}` gains `: Refrain`; a value or a `:` already there keeps its form.
  const before = text.slice(directive.start + 1, directive.valueStart)
  const value =
    directive.value !== ''
      ? name
      : before.includes(':')
        ? before.endsWith(':')
          ? ` ${name}`
          : name
        : `: ${name}`
  const nextText = text.slice(0, directive.valueStart) + value + text.slice(directive.valueEnd)
  const result = source.slice(0, line.start) + nextText + source.slice(line.start + text.length)
  return checked(
    parsed,
    result,
    (current) =>
      current.map((entry, position) =>
        position === index ? JSON.stringify([expectedKind, expectedLabel]) : entry,
      ),
    row.startLine,
  )
}

export function duplicateSection(source: string, index: number): SectionResult {
  const parsed = parseChart(source)
  const row = usable(readSections(source, parsed), index, true)
  if (!isRow(row)) return row
  const { bom, lines, eol } = linesOf(source)
  const copy = lines.slice(row.startLine, row.endLine + 1)
  const at = row.endLine + 1
  const changed = [
    ...lines.slice(0, at),
    { text: '', terminator: eol },
    ...copy,
    ...lines.slice(at),
  ]
  const result = joinExactly(bom, changed, eol)
  if (result === null) return SPLIT
  return checked(
    parsed,
    result,
    (current) => [...current.slice(0, index + 1), ...current.slice(index)],
    at + 1,
  )
}

/** Swaps a section's lines with its neighbour's; the lines between them stay where they are. */
export function moveSection(source: string, index: number, direction: -1 | 1): SectionResult {
  const parsed = parseChart(source)
  const list = readSections(source, parsed)
  const first = usable(list, direction === -1 ? index - 1 : index, true)
  const second = usable(list, direction === -1 ? index : index + 1, true)
  if (!isRow(first)) return first
  if (!isRow(second)) return second
  const { bom, lines, eol } = linesOf(source)
  const a = lines.slice(first.startLine, first.endLine + 1)
  const between = lines.slice(first.endLine + 1, second.startLine)
  if (second.origin === 'comment' && between.some((line) => line.text.trim() !== '')) {
    return { ok: false, reason: 'boundary' }
  }
  const b = lines.slice(second.startLine, second.endLine + 1)
  const changed = [
    ...lines.slice(0, first.startLine),
    ...b,
    ...between,
    ...a,
    ...lines.slice(second.endLine + 1),
  ]
  const movedTo = direction === -1 ? first.startLine : first.startLine + b.length + between.length
  const result = joinExactly(bom, changed, eol)
  if (result === null) return SPLIT
  return checked(
    parsed,
    result,
    (current) => {
      const next = [...current]
      const left = next[first.index]
      const right = next[second.index]
      if (left !== undefined && right !== undefined) {
        next[first.index] = right
        next[second.index] = left
      }
      return next
    },
    movedTo,
  )
}

export function deleteSection(source: string, index: number): SectionResult {
  const parsed = parseChart(source)
  const row = usable(readSections(source, parsed), index, true)
  if (!isRow(row)) return row
  const { bom, lines, eol } = linesOf(source)
  const changed = [...lines.slice(0, row.startLine), ...lines.slice(row.endLine + 1)]
  const kept = changed.length === 0 ? [{ text: '', terminator: '' }] : changed
  const result = joinExactly(bom, kept, eol)
  if (result === null) return SPLIT
  return checked(
    parsed,
    result,
    (current) => current.filter((_entry, position) => position !== index),
    Math.max(0, Math.min(row.startLine, kept.length - 1)),
  )
}
