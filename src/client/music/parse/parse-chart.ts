import { MAX_CHART_CHARS, MAX_REPAIRS } from '../limits'
import { isBalanced, lexLine, literalLines, readDirective, type LexToken } from '../source/lexer'
import { splitLines } from '../source/lines'
import { analyzeToken, isSolfegeToken, usesSolfege } from '../theory/chord-symbol'
import { parseKey } from '../theory/keys'
import type {
  ChartIssue,
  ChartIssueCode,
  ChartLine,
  ChartSection,
  ChordAnalysis,
  DirectiveRef,
  KeyEvent,
  LyricToken,
  ParsedChart,
  SourceLine,
} from '../types'
import { classify, normaliseName, sectionKindOf } from './directives'
import { readLine, type LineView } from './line-view'
import { emptyMetadata, readMetadata } from './metadata'
import { expandShortForm, readHead, readTag, tagEnd, type TagView } from './tag'

/**
 * `parseChart` (B1 PLAN.md §3; B1.1 PLAN.md §3): the line reader (`line-view.ts`) reads each
 * line's structure; the lexer gives exact offsets; the two are cross-checked line by line. Never
 * throws. The source is kept byte for byte. Charts read as they did before B1.1, apart from the
 * differences listed in B1.1 PLAN.md §3.6.
 */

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
 * The line to blank for a syntax error reported on `line` (0-based) (B1 PLAN.md §3.2, §17 AM1).
 * An unclosed `{` can be reported on a later line: the nearest non-blank line above is blamed
 * when it is unbalanced and the error is at the start of the line; when the reported line is
 * itself balanced, the nearest unbalanced line above it is. Literal-block lines are never blamed
 * for a later error (PR Round 1): brackets there are just text.
 */
function culprit(
  lines: readonly SourceLine[],
  blanked: ReadonlySet<number>,
  literal: ReadonlySet<number>,
  line: number,
  atLineStart: boolean,
): number {
  const at = Math.min(Math.max(line, 0), lines.length - 1)
  const unbalanced = (index: number): boolean =>
    index >= 0 &&
    !literal.has(index) &&
    !isComment(lines[index]?.text ?? '') &&
    !isBlank(lines, blanked, index) &&
    !isBalanced(lines[index]?.text ?? '')
  let above = at - 1
  while (above >= 0 && isBlank(lines, blanked, above)) above -= 1
  if (unbalanced(at)) return atLineStart && unbalanced(above) ? above : at
  for (let index = at - 1; index >= 0; index -= 1) {
    if (unbalanced(index)) return index
  }
  return at
}

const BOM = '\uFEFF'

/**
 * The text the line reader sees (PR Rounds 2–3): no leading BOM, lone directive lines without
 * their indent, literal-block bodies and blanked lines empty (their text is shown from the
 * source), and a block end missing its `}` given as the proper closer. The source never changes.
 */
function workingLine(
  lines: readonly SourceLine[],
  index: number,
  blanked: ReadonlySet<number>,
  masked: ReadonlySet<number>,
  replaced: ReadonlyMap<number, string>,
): string {
  const replacement = replaced.get(index)
  if (replacement !== undefined) return replacement
  const line = lines[index]
  if (line === undefined || blanked.has(index) || masked.has(index)) return ''
  const text = index === 0 && line.text.startsWith(BOM) ? line.text.slice(1) : line.text
  return /^\s+\{[^{}]*\}\s*$/.test(text) ? text.trim() : text
}

const SECTION_KINDS = new Set(['tab', 'grid', 'abc', 'ly', 'svg', 'textblock'])

/**
 * The kind of literal section a line opens: a lone, valid start directive with an optional
 * `: value`. An invalid one is a syntax error on its own line, as before B1.1.
 */
function sectionStart(text: string): string | null {
  if (!text.startsWith('{') || tagEnd(text, 0) !== text.length) return null
  const inner = text.slice(1, -1)
  const head = readHead(inner)
  if (head === null || !/^(?:[ \t]*:|[ \t]*$)/.test(head.rest) || readTag(inner) === null) {
    return null
  }
  const match = /^start_of_(\w+)$/.exec(expandShortForm(head.name))
  return match?.[1] !== undefined && SECTION_KINDS.has(match[1]) ? match[1] : null
}

/**
 * The first bare end directive of `kind` on a line, as `[start, end]`, or `null`. Inside a literal
 * section it ends the section wherever it stands; text before it on the line is literal text.
 */
function sectionEnd(text: string, kind: string): readonly [number, number] | null {
  const pattern = /\{[ \t]*([A-Za-z_]+)[ \t]*\}/g
  for (const match of text.matchAll(pattern)) {
    if (match[1] !== undefined && expandShortForm(match[1]) === `end_of_${kind}`) {
      return [match.index, match.index + match[0].length]
    }
  }
  return null
}

interface DocumentView {
  /** Where reading stopped at a syntax error: the 0-based line, and whether it is at its start. */
  readonly error: { readonly line: number; readonly atLineStart: boolean } | null
  /**
   * Whether a section ends after other text on its line, which made the line reader see one line
   * more than the chart has. Before B1.1 that showed the whole chart as written; it still does.
   */
  readonly split: boolean
  readonly views: readonly (LineView | undefined)[]
  /** Lines inside a literal section as the line reader sees it. */
  readonly sectionLines: ReadonlySet<number>
}

/**
 * Reads every working line in order, stopping at the first syntax error, as the pre-B1.1 reading
 * did (B1.1 PLAN.md §3.3 rule 5). A lone start directive opens a literal section only when its
 * bare end directive follows on a later line; that end must stand alone on its line, trailing
 * spaces aside (D5). A start whose end never comes opens nothing, and a later error is then
 * reported at the end of the chart, as before.
 */
function readDocument(working: readonly string[], cache: Map<string, LineView>): DocumentView {
  const views: (LineView | undefined)[] = []
  const sectionLines = new Set<number>()
  const read = (text: string): LineView => {
    let view = cache.get(text)
    if (view === undefined) {
      view = readLine(text)
      cache.set(text, view)
    }
    return view
  }
  // The next line that closes each kind of section, found in one backward pass, so finding a
  // section's end stays linear however many starts there are.
  const nextEnd = new Map<string, Int32Array>()
  const closerAfter = (kind: string, index: number): number => {
    let ends = nextEnd.get(kind)
    if (ends === undefined) {
      ends = new Int32Array(working.length + 1).fill(working.length)
      for (let line = working.length - 1; line >= 0; line -= 1) {
        ends[line] = sectionEnd(working[line] ?? '', kind) === null ? (ends[line + 1] ?? -1) : line
      }
      nextEnd.set(kind, ends)
    }
    return ends[index] ?? working.length
  }
  let reachesEnd = false
  // A section ended after other text on its line: reading goes on, and only a chart that then
  // reads without an error is shown as written (§13 B13).
  let split = false
  const fail = (line: number): DocumentView => {
    const last = working.length - 1
    const error = reachesEnd
      ? { line: last, atLineStart: (working[last] ?? '') === '' }
      : { line, atLineStart: false }
    return { error, split: false, views, sectionLines }
  }
  for (let index = 0; index < working.length; index += 1) {
    const text = working[index] ?? ''
    const kind = sectionStart(text)
    if (kind !== null) {
      const end = closerAfter(kind, index + 1)
      if (end < working.length) {
        const endText = working[end] ?? ''
        const [at, after] = sectionEnd(endText, kind) ?? [0, 0]
        const tail = endText.slice(after)
        const before = endText.slice(0, at)
        if (/^[ \t]*$/.test(before)) {
          if (!/^[ \t]*$/.test(tail)) return fail(end)
        } else if (tail !== '' || !isBalanced(before)) {
          return fail(end)
        } else {
          split = true
        }
        views[index] = read(text)
        for (let inside = index + 1; inside < end; inside += 1) sectionLines.add(inside)
        views[end] = { ...read(endText), onlyTags: true }
        index = end
        continue
      }
      reachesEnd = true
    }
    const view = read(text)
    if (view.error) return fail(index)
    views[index] = view
  }
  return { error: null, split, views, sectionLines }
}

type ParseOutcome =
  | { readonly ok: true; readonly document: DocumentView }
  | { readonly ok: false; readonly code: ChartIssueCode }

/** Reads with bounded repair (B1 PLAN.md §3.2, §17 AM1). Blanked lines are recorded in `blanked`. */
function readWithRepair(
  lines: readonly SourceLine[],
  blanked: Set<number>,
  literal: ReadonlySet<number>,
  replaced: ReadonlyMap<number, string>,
): ParseOutcome {
  const cache = new Map<string, LineView>()
  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt += 1) {
    const working = lines.map((_, index) => workingLine(lines, index, blanked, literal, replaced))
    const document = readDocument(working, cache)
    // One line more than the chart, and nothing else to repair: shown as written (§13 B10, B13).
    if (document.error === null && document.split) return { ok: false, code: 'unreadable' }
    if (document.error === null) return { ok: true, document }
    const target = culprit(lines, blanked, literal, document.error.line, document.error.atLineStart)
    if (blanked.has(target)) return { ok: false, code: 'unreadable' }
    blanked.add(target)
  }
  return { ok: false, code: 'unreadable' }
}

interface Builder {
  readonly issues: ChartIssue[]
  readonly directives: DirectiveRef[]
  readonly keyEvents: KeyEvent[]
  readonly sections: ChartSection[]
  openSection: number | null
  /** Line index of a nested standalone `{soh}` inside an open non-harmony section, or `null`. */
  openHarmony: number | null
  capo: number | null
}

const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i

/** Records one directive (its reading and its lexer span) and applies its effects. */
function addDirective(
  builder: Builder,
  tag: TagView,
  token: Extract<LexToken, { kind: 'directive' }>,
  line: number,
  standalone: boolean,
): number {
  const span = readDirective(token.inner, token.start + 1)
  const viaMeta = span.name === 'meta'
  const name = viaMeta ? (span.metaName ?? '') : normaliseName(tag.name)
  const rawClassified = classify(name, viaMeta && name !== 'key', tag.selector)
  // `{soh}`/`{eoh}` act as block delimiters only when standalone on their own line; inline
  // SongBook highlight pairs (`[G]Sing {soh}(Louder){eoh} now`) stay `kept` inside lyric tokens.
  const isHarmonyTag = name === 'start_of_harmony' || name === 'end_of_harmony'
  const classified =
    isHarmonyTag && !standalone ? { kind: 'kept' as const, known: true } : rawClassified
  // `{start_of_verse label="…"}` has attributes and no value.
  const value = Object.keys(tag.attributes).length > 0 ? '' : span.value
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
    selector: tag.selector,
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
      const kind = sectionKindOf(name)
      const rawLabel = value !== '' ? value : (tag.attributes.label ?? '')
      const label = kind === 'harmony' && HEX_COLOR_RE.test(rawLabel) ? '' : rawLabel
      // Nested standalone `{soh}` inside a non-harmony section stays inside its parent section
      // without creating an overlapping ChartSection (`sectionStart` does not push a section here).
      if (kind === 'harmony' && builder.openSection !== null) {
        const parent = builder.sections[builder.openSection]
        if (parent?.kind === 'harmony' || builder.openHarmony !== null) {
          builder.issues.push({ code: 'sectionMismatch', line })
        } else {
          builder.openHarmony = line
        }
        break
      }
      if (builder.openHarmony !== null) {
        builder.issues.push({ code: 'sectionMismatch', line })
        builder.openHarmony = null
      }
      // A section opened inside another closes the first one (B1 PLAN.md §3.3).
      if (builder.openSection !== null) builder.issues.push({ code: 'sectionMismatch', line })
      builder.sections.push({
        kind,
        label: label === '' ? null : label,
        startLine: line,
        endLine: line,
      })
      builder.openSection = builder.sections.length - 1
      break
    }
    case 'sectionEnd': {
      const endKind = sectionKindOf(name)
      if (endKind === 'harmony') {
        if (builder.openHarmony !== null) {
          builder.openHarmony = null
          break
        }
        const open =
          builder.openSection === null ? undefined : builder.sections[builder.openSection]
        if (open?.kind === 'harmony') {
          extendOpenSection(builder, line)
          builder.openSection = null
        } else {
          // Stray `{eoh}` emits sectionMismatch without closing an enclosing non-harmony section.
          builder.issues.push({ code: 'sectionMismatch', line })
        }
        break
      }
      if (builder.openHarmony !== null) {
        builder.issues.push({ code: 'sectionMismatch', line })
        builder.openHarmony = null
      }
      const open = builder.openSection === null ? undefined : builder.sections[builder.openSection]
      if (open === undefined || open.kind !== endKind) {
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

/** Whether the lexer and the line reader agree on a line's chords, annotations and directives. */
function agrees(tokens: readonly LexToken[], view: LineView): boolean {
  const chords = tokens.flatMap((token) =>
    token.kind === 'chord' && token.raw !== '' ? [token.raw] : [],
  )
  const annotations = tokens.flatMap((token) => (token.kind === 'annotation' ? [token.text] : []))
  const directives = tokens.filter((token) => token.kind === 'directive').length
  return (
    directives === view.tags.length &&
    chords.join('\u0000') === view.chords.join('\u0000') &&
    annotations.join('\u0000') === view.annotations.join('\u0000')
  )
}

export function parseChart(source: string): ParsedChart {
  const lines = splitLines(source)
  if (source.length > MAX_CHART_CHARS) return rawChart(source, lines, 'tooLarge')
  const blanked = new Set<number>()
  const blocks = literalLines(lines.map((line) => line.text))
  const literal = blocks.lines
  // A block end missing its `}` is the broken line; the reader sees the proper closer instead,
  // so the block still ends where the musician meant it to (PR Round 3).
  for (const index of blocks.brokenEnds.keys()) blanked.add(index)
  const outcome = readWithRepair(lines, blanked, literal, blocks.brokenEnds)
  if (!outcome.ok) return rawChart(source, lines, outcome.code)
  const { views, sectionLines } = outcome.document

  const builder: Builder = {
    issues: [],
    directives: [],
    keyEvents: [],
    sections: [],
    openSection: null,
    openHarmony: null,
    capo: null,
  }
  for (const index of [...blanked].sort((a, b) => a - b)) {
    builder.issues.push({ code: 'unreadableLine', line: index })
  }
  if (blocks.unclosed) builder.issues.push({ code: 'unclosedBlock', line: null })

  // A line is literal when it sits inside a literal block, even one whose end is missing (PR
  // Rounds 1–3): its brackets are never chords. A line only the reader's section calls literal
  // is a disagreement, so it is shown as written rather than silently skipped.
  const lexed = lines.map((line, index) =>
    blanked.has(index) || literal.has(index) ? null : lexLine(line.text),
  )
  // Chord tokens of lyric lines only, to recognise solfège charts first (B1 PLAN.md §4.1).
  const bracketTokens = lexed.flatMap((tokens, index) =>
    views[index]?.onlyComment === true
      ? []
      : (tokens ?? []).flatMap((token) => (token.kind === 'chord' ? [token.raw] : [])),
  )
  const solfege = usesSolfege(bracketTokens)
  if (solfege) builder.issues.push({ code: 'solfegeChords', line: null })
  const analyzedChords = new Map<string, ChordAnalysis>()
  const analyzeChord = (raw: string): ChordAnalysis => {
    const cached = analyzedChords.get(raw)
    if (cached !== undefined) return cached
    const next: ChordAnalysis =
      solfege && isSolfegeToken(raw) ? { kind: 'text', raw } : analyzeToken(raw)
    analyzedChords.set(raw, next)
    return next
  }

  const chartLines: ChartLine[] = lines.map((sourceLine, index): ChartLine => {
    const text = sourceLine.text
    const tokens = lexed[index] ?? null
    const view = views[index]
    const sectionAtStart = builder.openSection
    const unreadable = (): ChartLine => {
      builder.issues.push({ code: 'unreadableLine', line: index })
      return { kind: 'unreadable', index, section: sectionAtStart, text }
    }
    if (blanked.has(index)) return { kind: 'unreadable', index, section: sectionAtStart, text }
    if (!literal.has(index) && sectionLines.has(index)) return unreadable()
    if (literal.has(index)) {
      extendOpenSection(builder, index)
      return { kind: 'literal', index, section: sectionAtStart, text }
    }
    // `# note`, `  # note` and `[]# note` are comment lines (PR Round 3).
    if (view?.onlyComment === true) return { kind: 'comment', index, section: sectionAtStart }
    if (
      tokens !== null &&
      tokens.some((token) => token.kind === 'comment') &&
      tokens.every(
        (token) => token.kind === 'comment' || (token.kind === 'text' && token.text.trim() === ''),
      )
    ) {
      return { kind: 'comment', index, section: sectionAtStart }
    }
    if (text.trim() === '') {
      extendOpenSection(builder, index)
      return { kind: 'blank', index, section: sectionAtStart }
    }
    if (tokens === null || view === undefined || !agrees(tokens, view)) return unreadable()
    const strayText = tokens.some(
      (token) =>
        token.kind !== 'directive' &&
        token.kind !== 'comment' &&
        !(token.kind === 'text' && token.text.trim() === ''),
    )
    if (view.onlyTags && strayText) return unreadable()
    const sectionsBefore = builder.sections.length
    let tagIndex = 0
    const lyricTokens: LyricToken[] = []
    const directiveIndexes: number[] = []
    for (const token of tokens) {
      if (token.kind === 'directive') {
        const tag = view.tags[tagIndex]
        tagIndex += 1
        if (tag === undefined) continue
        const standalone =
          view.onlyTags &&
          view.tags.length === 1 &&
          text.slice(token.start, token.end) === text.trim()
        const directive = addDirective(builder, tag, token, index, standalone)
        directiveIndexes.push(directive)
        lyricTokens.push({ kind: 'directive', directive, start: token.start, end: token.end })
      } else if (token.kind === 'chord') {
        if (token.raw === '') continue
        const analysis = analyzeChord(token.raw)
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
    return view.onlyTags
      ? { kind: 'directive', index, section, directives: directiveIndexes }
      : { kind: 'lyrics', index, section, tokens: lyricTokens }
  })
  if (builder.openHarmony !== null) {
    builder.issues.push({ code: 'sectionMismatch', line: lines.length - 1 })
  }
  if (builder.openSection !== null) {
    builder.issues.push({ code: 'sectionMismatch', line: lines.length - 1 })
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
