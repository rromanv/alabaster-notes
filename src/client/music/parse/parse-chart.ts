import { ChordLyricsPair, ChordProParser, Comment, Literal, Tag, type Song } from 'chordsheetjs'

import { MAX_CHART_CHARS, MAX_REPAIRS } from '../limits'
import { isBalanced, lexLine, literalLines, readDirective, type LexToken } from '../source/lexer'
import { splitLines, workingText } from '../source/lines'
import { analyzeToken, isSolfegeToken, usesSolfege } from '../theory/chord-symbol'
import { parseKey } from '../theory/keys'
import type {
  ChartIssue,
  ChartIssueCode,
  ChartLine,
  ChartSection,
  DirectiveRef,
  KeyEvent,
  LyricToken,
  ParsedChart,
  SourceLine,
} from '../types'
import { classify, normaliseName, sectionKindOf } from './directives'
import { emptyMetadata, readMetadata } from './metadata'

/**
 * `parseChart` (PLAN.md §3): ChordSheetJS reads structure; the lexer gives exact offsets; the two
 * are cross-checked line by line. Never throws. The source is kept byte for byte.
 */

interface Located {
  readonly location: { readonly start: { readonly line: number; readonly column: number } }
}

function isLocated(error: unknown): error is Located {
  if (!(error instanceof Error) || !('location' in error)) return false
  const { location } = error
  if (typeof location !== 'object' || location === null || !('start' in location)) return false
  const { start } = location
  return (
    typeof start === 'object' &&
    start !== null &&
    'line' in start &&
    typeof start.line === 'number' &&
    'column' in start &&
    typeof start.column === 'number'
  )
}

function rawChart(source: string, lines: readonly SourceLine[], code: ChartIssueCode): ParsedChart {
  return {
    source,
    mode: 'raw',
    lines,
    chartLines: lines.map((line, index) =>
      line.text.trim() === ''
        ? { kind: 'blank', index, section: null }
        : { kind: 'unreadable', index, section: null, text: line.text },
    ),
    sections: [],
    directives: [],
    keyEvents: [],
    metadata: emptyMetadata(),
    issues: [{ code, line: null }],
  }
}

function isBlank(
  lines: readonly SourceLine[],
  blanked: ReadonlySet<number>,
  index: number,
): boolean {
  return blanked.has(index) || (lines[index]?.text.trim() ?? '') === ''
}

/** `# …` lines are ChordPro comments: brackets there are just text (PR Round 2). */
function isComment(text: string): boolean {
  return /^\s*#/.test(text)
}

/**
 * The line to blank for a syntax error reported at `line` (1-based), `column` (PLAN.md §3.2,
 * §17 AM1). An unclosed `{` is reported on a later line: the nearest non-blank line above is
 * blamed when it is unbalanced; when the reported line is itself balanced, the nearest unbalanced
 * line above it is, since an open directive can swallow lines. Literal-block lines are never
 * blamed for a later error (PR Round 1): brackets there are just text.
 */
function culprit(
  lines: readonly SourceLine[],
  blanked: ReadonlySet<number>,
  literal: ReadonlySet<number>,
  line: number,
  column: number,
): number {
  const at = Math.min(Math.max(line - 1, 0), lines.length - 1)
  const unbalanced = (index: number): boolean =>
    index >= 0 &&
    !literal.has(index) &&
    !isComment(lines[index]?.text ?? '') &&
    !isBlank(lines, blanked, index) &&
    !isBalanced(lines[index]?.text ?? '')
  let above = at - 1
  while (above >= 0 && isBlank(lines, blanked, above)) above -= 1
  if (unbalanced(at)) return column === 1 && unbalanced(above) ? above : at
  for (let index = at - 1; index >= 0; index -= 1) {
    if (unbalanced(index)) return index
  }
  return at
}

type ParseOutcome =
  | { readonly ok: true; readonly song: Song; readonly warnings: ChordProParser['warnings'] }
  | { readonly ok: false; readonly code: ChartIssueCode }

/** Parses with bounded repair (PLAN.md §3.2, §17 AM1). Blanked lines are recorded in `blanked`. */
function parseWithRepair(
  lines: readonly SourceLine[],
  blanked: Set<number>,
  literal: ReadonlySet<number>,
  replaced: ReadonlyMap<number, string>,
): ParseOutcome {
  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt += 1) {
    const parser = new ChordProParser()
    let song: Song
    try {
      song = parser.parse(workingText(lines, blanked, literal, replaced))
    } catch (error) {
      if (!isLocated(error)) return { ok: false, code: 'unreadable' }
      const target = culprit(
        lines,
        blanked,
        literal,
        error.location.start.line,
        error.location.start.column,
      )
      if (blanked.has(target)) return { ok: false, code: 'unreadable' }
      blanked.add(target)
      continue
    }
    if (song.lines.length === lines.length) return { ok: true, song, warnings: parser.warnings }
    // A directive left open swallowed later lines without an error: blank the first such line.
    const open = lines.findIndex(
      (line, index) =>
        !blanked.has(index) &&
        !literal.has(index) &&
        !isComment(line.text) &&
        line.text.includes('{') &&
        !isBalanced(line.text),
    )
    if (open === -1) return { ok: false, code: 'structureMismatch' }
    blanked.add(open)
  }
  return { ok: false, code: 'unreadable' }
}

interface Builder {
  readonly issues: ChartIssue[]
  readonly directives: DirectiveRef[]
  readonly keyEvents: KeyEvent[]
  readonly sections: ChartSection[]
  openSection: number | null
  capo: number | null
}

/** Records one directive (a Tag and its lexer span) and applies its effects. */
function addDirective(
  builder: Builder,
  tag: Tag,
  token: Extract<LexToken, { kind: 'directive' }>,
  line: number,
): number {
  const span = readDirective(token.inner, token.start + 1)
  const viaMeta = span.name === 'meta'
  const name = viaMeta ? (span.metaName ?? '') : normaliseName(tag.name)
  const selector = tag.selector === '' ? null : tag.selector
  const classified = classify(name, viaMeta && name !== 'key', selector)
  // `{start_of_verse label="…"}` has attributes and no value; ChordSheetJS knows which is which.
  const value = Object.keys(tag.attributes).length > 0 && tag.value === '' ? '' : span.value
  const index = builder.directives.length
  builder.directives.push({
    line,
    start: token.start,
    end: token.end,
    name,
    originalName: tag.originalName,
    value,
    valueStart: span.valueStart,
    valueEnd: span.valueEnd,
    attributes: { ...tag.attributes },
    selector,
    kind: classified.kind,
    known: classified.known,
    ...(classified.commentStyle === undefined ? {} : { commentStyle: classified.commentStyle }),
  })
  switch (classified.kind) {
    case 'key': {
      const read = parseKey(span.value)
      if (read === null) builder.issues.push({ code: 'invalidKey', line, text: span.value })
      builder.keyEvents.push({
        line,
        offset: token.start,
        directive: index,
        key: read?.key ?? null,
        tonicStart: span.valueStart + (read?.tonicStart ?? 0),
        tonicEnd: span.valueStart + (read?.tonicEnd ?? 0),
      })
      break
    }
    case 'capoHint': {
      const capo = /^\d{1,2}$/.test(span.value) ? Number(span.value) : NaN
      if (Number.isInteger(capo) && capo >= 0 && capo <= 11) {
        builder.capo ??= capo
        builder.issues.push({ code: 'capoHint', line, text: span.value })
      } else {
        builder.issues.push({ code: 'invalidCapo', line, text: span.value })
      }
      break
    }
    case 'transposeInstruction':
      builder.issues.push({ code: 'transposeInstruction', line, text: span.value })
      break
    case 'sectionStart': {
      // A section opened inside another closes the first one (PLAN.md §3.3).
      if (builder.openSection !== null) builder.issues.push({ code: 'sectionMismatch', line })
      const label = value !== '' ? value : (tag.attributes.label ?? '')
      builder.sections.push({
        kind: sectionKindOf(name),
        label: label === '' ? null : label,
        startLine: line,
        endLine: line,
      })
      builder.openSection = builder.sections.length - 1
      break
    }
    case 'sectionEnd': {
      const open = builder.openSection === null ? undefined : builder.sections[builder.openSection]
      if (open === undefined || open.kind !== sectionKindOf(name)) {
        builder.issues.push({ code: 'sectionMismatch', line })
      }
      extendOpenSection(builder, line)
      builder.openSection = null
      break
    }
    default:
      break
  }
  return index
}

function extendOpenSection(builder: Builder, line: number): void {
  if (builder.openSection === null) return
  const open = builder.sections[builder.openSection]
  if (open !== undefined) builder.sections[builder.openSection] = { ...open, endLine: line }
}

/** Whether the lexer and ChordSheetJS agree on a line's chords, annotations and tags (§3.2). */
function agrees(tokens: readonly LexToken[], items: readonly unknown[]): boolean {
  const ours = {
    chords: tokens.flatMap((token) =>
      token.kind === 'chord' && token.raw !== '' ? [token.raw] : [],
    ),
    annotations: tokens.flatMap((token) => (token.kind === 'annotation' ? [token.text] : [])),
    tags: tokens.filter((token) => token.kind === 'directive').length,
  }
  const theirs = { chords: [] as string[], annotations: [] as string[], tags: 0 }
  for (const item of items) {
    if (item instanceof ChordLyricsPair) {
      const chord = item.chords.trim()
      if (chord !== '') theirs.chords.push(chord)
      if (item.annotation !== null && item.annotation !== '')
        theirs.annotations.push(item.annotation)
    } else if (item instanceof Tag) {
      theirs.tags += 1
    }
  }
  return (
    ours.tags === theirs.tags &&
    ours.chords.join('\u0000') === theirs.chords.join('\u0000') &&
    ours.annotations.join('\u0000') === theirs.annotations.join('\u0000')
  )
}

export function parseChart(source: string): ParsedChart {
  const lines = splitLines(source)
  if (source.length > MAX_CHART_CHARS) return rawChart(source, lines, 'tooLarge')
  const blanked = new Set<number>()
  const blocks = literalLines(lines.map((line) => line.text))
  const literal = blocks.lines
  // A block end missing its `}` is the broken line; the parser sees the proper closer instead,
  // so the block still ends where the musician meant it to (PR Round 3).
  for (const index of blocks.brokenEnds.keys()) blanked.add(index)
  const outcome = parseWithRepair(lines, blanked, literal, blocks.brokenEnds)
  if (!outcome.ok) return rawChart(source, lines, outcome.code)

  const builder: Builder = {
    issues: [],
    directives: [],
    keyEvents: [],
    sections: [],
    openSection: null,
    capo: null,
  }
  for (const index of [...blanked].sort((a, b) => a - b)) {
    builder.issues.push({ code: 'unreadableLine', line: index })
  }
  if (blocks.unclosed) builder.issues.push({ code: 'unclosedBlock', line: null })

  // A line is literal when it sits inside a literal block, even one whose end is missing (PR
  // Rounds 1–3): its brackets are never chords. A line ChordSheetJS alone calls literal is a
  // disagreement, so it is shown as written rather than silently skipped.
  const isLiteral = (index: number): boolean => literal.has(index)
  const parserOnlyLiteral = (index: number): boolean =>
    !literal.has(index) &&
    (outcome.song.lines[index]?.items.some((item) => item instanceof Literal) ?? false)
  const lexed = lines.map((line, index) =>
    blanked.has(index) || isLiteral(index) ? null : lexLine(line.text),
  )
  // Chord tokens of lyric lines only, to recognise solfège charts first (PLAN.md §4.1).
  const bracketTokens = lexed.flatMap((tokens, index) =>
    outcome.song.lines[index]?.items.every((item) => item instanceof Comment) === true
      ? []
      : (tokens ?? []).flatMap((token) => (token.kind === 'chord' ? [token.raw] : [])),
  )
  const solfege = usesSolfege(bracketTokens)
  if (solfege) builder.issues.push({ code: 'solfegeChords', line: null })

  const chartLines: ChartLine[] = []
  outcome.song.lines.forEach((songLine, index) => {
    const sourceLine = lines[index]
    const text = sourceLine?.text ?? ''
    const tokens = lexed[index] ?? null
    const sectionAtStart = builder.openSection
    const push = (line: ChartLine): void => {
      chartLines.push(line)
    }
    if (blanked.has(index)) {
      push({ kind: 'unreadable', index, section: sectionAtStart, text })
      return
    }
    if (parserOnlyLiteral(index)) {
      builder.issues.push({ code: 'unreadableLine', line: index })
      push({ kind: 'unreadable', index, section: sectionAtStart, text })
      return
    }
    const items = songLine.items
    if (isLiteral(index)) {
      extendOpenSection(builder, index)
      push({ kind: 'literal', index, section: sectionAtStart, text })
      return
    }
    if (items.length > 0 && items.every((item) => item instanceof Comment)) {
      push({ kind: 'comment', index, section: sectionAtStart })
      return
    }
    if (text.trim() === '' && items.every((item) => !(item instanceof Tag))) {
      extendOpenSection(builder, index)
      push({ kind: 'blank', index, section: sectionAtStart })
      return
    }
    const unreadable = (): void => {
      builder.issues.push({ code: 'unreadableLine', line: index })
      push({ kind: 'unreadable', index, section: sectionAtStart, text })
    }
    if (tokens === null || !agrees(tokens, items)) {
      unreadable()
      return
    }
    // `  # note` (an indented comment) is a comment line too (PR Round 3).
    if (
      tokens.some((token) => token.kind === 'comment') &&
      tokens.every(
        (token) => token.kind === 'comment' || (token.kind === 'text' && token.text.trim() === ''),
      )
    ) {
      push({ kind: 'comment', index, section: sectionAtStart })
      return
    }
    const tags = items.filter((item): item is Tag => item instanceof Tag)
    const allTags = items.length > 0 && items.length === tags.length
    const strayText = tokens.some(
      (token) =>
        token.kind !== 'directive' &&
        token.kind !== 'comment' &&
        !(token.kind === 'text' && token.text.trim() === ''),
    )
    if (allTags && strayText) {
      unreadable()
      return
    }
    const sectionsBefore = builder.sections.length
    let tagIndex = 0
    const lyricTokens: LyricToken[] = []
    const directiveIndexes: number[] = []
    for (const token of tokens) {
      if (token.kind === 'directive') {
        const tag = tags[tagIndex]
        tagIndex += 1
        if (tag === undefined) continue
        const directive = addDirective(builder, tag, token, index)
        directiveIndexes.push(directive)
        lyricTokens.push({ kind: 'directive', directive, start: token.start, end: token.end })
      } else if (token.kind === 'chord') {
        if (token.raw === '') continue
        const analysis =
          solfege && isSolfegeToken(token.raw)
            ? { kind: 'text' as const, raw: token.raw }
            : analyzeToken(token.raw)
        if (analysis.kind === 'text') {
          builder.issues.push({ code: 'unsupportedChord', line: index, text: token.raw })
        } else if (analysis.kind === 'chord' && analysis.quality === null) {
          builder.issues.push({ code: 'unrecognizedQuality', line: index, text: token.raw })
        }
        lyricTokens.push({
          kind: 'chord',
          chord: analysis,
          start: token.start,
          end: token.end,
          rawStart: token.rawStart,
        })
      } else {
        lyricTokens.push(token)
      }
    }
    const openedHere = builder.sections.length > sectionsBefore ? builder.sections.length - 1 : null
    const section = openedHere ?? sectionAtStart
    extendOpenSection(builder, index)
    if (allTags) push({ kind: 'directive', index, section, directives: directiveIndexes })
    else push({ kind: 'lyrics', index, section, tokens: lyricTokens })
  })
  if (builder.openSection !== null) {
    builder.issues.push({ code: 'sectionMismatch', line: lines.length - 1 })
  }
  for (const warning of outcome.warnings) {
    const line = warning.lineNumber === null ? null : Math.max(warning.lineNumber - 1, 0)
    builder.issues.push({ code: 'sectionMismatch', line })
  }
  return {
    source,
    mode: 'structured',
    lines,
    chartLines,
    sections: builder.sections,
    directives: builder.directives,
    keyEvents: builder.keyEvents,
    metadata: readMetadata(builder.directives, builder.keyEvents, builder.capo),
    issues: builder.issues,
  }
}
