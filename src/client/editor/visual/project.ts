import { inferCommentSectionKind, parseCommentSectionHeading } from '@/library/section-map'
import {
  lexLine,
  literalLines,
  parseChart,
  type ChartLine,
  type DirectiveRef,
  type LexToken,
  type ParsedChart,
} from '@/music'

/**
 * Text → visual document (B3 PLAN.md §3.2). Each source line becomes one block, except a literal
 * block (tab, grid, …), which becomes one. Lyric lines the lexer and the parser read the same way
 * are editable; every other line is kept exactly as written and locked. Pure: no Tiptap here.
 */
export type KeptRole =
  'details' | 'meta' | 'sectionStart' | 'sectionEnd' | 'note' | 'literal' | 'custom'

export type Inline =
  | { readonly type: 'text'; readonly text: string }
  /** `inner` is the exact text between `[` and `]`. */
  | { readonly type: 'chord'; readonly inner: string }

export type Block =
  | { readonly type: 'lyric'; readonly eol: string; readonly content: readonly Inline[] }
  | {
      readonly type: 'kept'
      /** The line, or a literal block's lines, exactly as written (inner terminators kept). */
      readonly raw: string
      readonly eol: string
      readonly role: KeptRole
      /** A section's own label, for its heading. */
      readonly label: string | null
      /** A section's kind (`verse`, `chorus`, …). */
      readonly kind: string | null
      /** A literal block still open at the end of the chart: nothing can follow it. */
      readonly unclosed?: boolean
    }

export interface Projection {
  readonly bom: boolean
  /** The chart's own line ending: its first terminator, else `\n`. */
  readonly eol: string
  readonly blocks: readonly Block[]
  /** Lines the visual editor can't edit and COPY.md's warning covers (§3.7). */
  readonly hasCustom: boolean
}

export const BOM = '\uFEFF'

/** Directives Edit Details edits (B2 `EditableField`); the first key change is handled apart. */
const DETAILS = new Set([
  'title',
  'artist',
  'composer',
  'tempo',
  'time',
  'duration',
  'copyright',
  'language',
])

/**
 * Common song-header metadata directives emitted by SongSelect, OnSong, and Planning Center
 * exports that carry no layout/formatting behavior and are safely locked as `Chart details`.
 */
const COMMON_META_DIRECTIVES = new Set([
  'ccli',
  'cc',
  'ccli_number',
  'ccli_song_number',
  'flow',
  'bpm',
  'time_signature',
  'original_key',
  'key_actual',
  'keywords',
  'tags',
  'book',
  'number',
  'author',
  'topic',
  'scripture',
  'restrictions',
  'midi',
  'footer',
  'header',
])

/** A lyric line's text and chords, if the lexer reads it as nothing else. */
export function lyricContent(text: string): Inline[] | null {
  const tokens = lexLine(text)
  if (tokens === null) return null
  const content: Inline[] = []
  for (const token of tokens) {
    if (token.kind === 'text') content.push({ type: 'text', text: token.text })
    else if (token.kind === 'chord' || token.kind === 'annotation') {
      if (!markOk(token)) return null
      content.push({ type: 'chord', inner: text.slice(token.start + 1, token.end - 1) })
    } else return null
  }
  return content
}

function markOk(token: Extract<LexToken, { kind: 'chord' | 'annotation' }>): boolean {
  return token.kind === 'chord' ? token.raw !== '' : token.text !== ''
}

/** The parser's chords and cues on a lyric line agree with the lexer's (§3.2). */
function parserAgrees(
  line: Extract<ChartLine, { kind: 'lyrics' }>,
  content: readonly Inline[],
): boolean {
  const fromParser = line.tokens.flatMap((token): string[] => {
    if (token.kind === 'chord') return [`c:${token.chord.raw}`]
    if (token.kind === 'annotation') return [`a:${token.text}`]
    if (token.kind === 'directive' || token.kind === 'comment') return ['!']
    return []
  })
  const fromLexer = content.flatMap((inline): string[] => {
    if (inline.type !== 'chord') return []
    return inline.inner.startsWith('*')
      ? [`a:${inline.inner.slice(1)}`]
      : [`c:${inline.inner.trim()}`]
  })
  return JSON.stringify(fromParser) === JSON.stringify(fromLexer)
}

function roleOf(parsed: ParsedChart, directive: DirectiveRef, index: number): KeptRole {
  switch (directive.kind) {
    case 'metadata':
      return directive.selector === null && DETAILS.has(directive.name) ? 'details' : 'meta'
    case 'key':
      return parsed.keyEvents[0]?.directive === index ? 'details' : 'meta'
    case 'capoHint':
      return 'meta'
    case 'sectionStart':
      return 'sectionStart'
    case 'sectionEnd':
      return 'sectionEnd'
    case 'comment':
    case 'chorusRecall':
      return 'note'
    case 'transposeInstruction':
      return 'custom'
    case 'kept':
      return (directive.selector === null && COMMON_META_DIRECTIVES.has(directive.name)) ||
        (directive.name === 'define' &&
          (directive.selector === null || directive.selector.toLowerCase() === 'guitar'))
        ? 'meta'
        : 'custom'
  }
}

function commentSectionHeadings(
  parsed: ParsedChart,
  literal: ReadonlyMap<number, { end: number; unclosed: boolean }>,
): Map<number, string> {
  const candidates: Array<{ readonly line: number; readonly label: string }> = []
  const headingLines = new Set<number>()
  for (let i = 0; i < parsed.lines.length; i += 1) {
    if (literal.has(i)) {
      i = literal.get(i)?.end ?? i
      continue
    }
    const chartLine = parsed.chartLines[i]
    const text = parsed.lines[i]?.text ?? ''
    if (
      chartLine?.kind !== 'directive' ||
      chartLine.section !== null ||
      chartLine.directives.length !== 1
    ) {
      continue
    }
    const directive = parsed.directives[chartLine.directives[0] ?? -1]
    if (
      directive?.kind !== 'comment' ||
      text.slice(directive.start, directive.end) !== text.trim()
    ) {
      continue
    }
    const label = parseCommentSectionHeading({
      kind: 'comment',
      style: directive.commentStyle ?? 'plain',
      text: directive.value,
    })
    if (label !== null) {
      candidates.push({ line: i, label })
      headingLines.add(i)
    }
  }

  const promoted = new Map<number, string>()
  for (const { line, label } of candidates) {
    let hasBody = false
    for (let j = line + 1; j < parsed.lines.length; j += 1) {
      if (literal.has(j) || headingLines.has(j)) break
      const nextLine = parsed.chartLines[j]
      if (nextLine === undefined || nextLine.section !== null) break
      if (nextLine.kind !== 'blank') {
        hasBody = true
        break
      }
    }
    if (hasBody) promoted.set(line, label)
  }
  return promoted
}

function keptLine(
  parsed: ParsedChart,
  index: number,
  text: string,
  commentHeadings: ReadonlyMap<number, string>,
): { role: KeptRole; label: string | null; kind: string | null } {
  const line = parsed.chartLines[index]
  if (line?.kind === 'comment') return { role: 'note', label: null, kind: null }
  if (line?.kind !== 'directive' || line.directives.length !== 1) {
    return { role: 'custom', label: null, kind: null }
  }
  const directiveIndex = line.directives[0] ?? -1
  const directive = parsed.directives[directiveIndex]
  // Only a line that holds that one directive and whitespace (`trim` also drops a BOM).
  if (directive === undefined || text.slice(directive.start, directive.end) !== text.trim()) {
    return { role: 'custom', label: null, kind: null }
  }
  const role = roleOf(parsed, directive, directiveIndex)
  if (role === 'sectionStart' || role === 'sectionEnd') {
    const section = line.section === null ? undefined : parsed.sections[line.section]
    // Nested standalone `{soh}`/`{eoh}` inside a non-harmony section stays `role: 'note'` with
    // `label: null` so it never triggers `isCommentSection` or splits the enclosing section card.
    if (
      (directive.name === 'start_of_harmony' || directive.name === 'end_of_harmony') &&
      section !== undefined &&
      section.kind !== 'harmony'
    ) {
      return { role: 'note', label: null, kind: 'vocalCue' }
    }
    return { role, label: section?.label ?? null, kind: section?.kind ?? null }
  }
  if (directive.name === 'define' && role === 'meta') {
    return { role: 'meta', label: null, kind: 'define' }
  }
  if (directive.kind === 'chorusRecall' && role === 'note') {
    return { role: 'note', label: null, kind: 'chorusRecall' }
  }
  const commentLabel = commentHeadings.get(index)
  if (role === 'note' && commentLabel !== undefined) {
    return { role, label: commentLabel, kind: inferCommentSectionKind(commentLabel) }
  }
  return { role, label: null, kind: null }
}

/**
 * Literal blocks as line ranges, exactly as the lexer (and so the parser) finds them (§3.2): a
 * block opens only on a line of its own and runs to its own end, or to the end of the chart.
 */
function literalRanges(
  parsed: ParsedChart,
  texts: readonly string[],
): Map<number, { end: number; unclosed: boolean }> | null {
  const blocks = literalLines(texts)
  const ranges = new Map<number, { end: number; unclosed: boolean }>()
  const covered = new Set<number>()
  for (const range of blocks.ranges) {
    const end = range.end ?? texts.length - 1
    ranges.set(range.start, { end, unclosed: range.end === null })
    for (let line = range.start; line <= end; line += 1) covered.add(line)
  }
  // The parser reads the same lines as literal; if it ever didn't, Visual isn't offered.
  for (const line of parsed.chartLines) {
    if (line.kind === 'literal' && !covered.has(line.index)) return null
  }
  return ranges
}

export function project(
  source: string,
  parsed: ParsedChart = parseChart(source),
): Projection | null {
  if (parsed.mode === 'raw') return null
  const bom = source.startsWith(BOM)
  const lines = parsed.lines.map((line, index) => ({
    // The BOM belongs to the document alone (§3.2).
    text: index === 0 && bom ? line.text.slice(1) : line.text,
    terminator: line.terminator,
  }))
  const eol = lines.find((line) => line.terminator !== '')?.terminator ?? '\n'
  const literal = literalRanges(
    parsed,
    lines.map((line) => line.text),
  )
  if (literal === null) return null
  const commentHeadings = commentSectionHeadings(parsed, literal)
  const blocks: Block[] = []
  let hasCustom = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === undefined) break
    const block = literal.get(index)
    if (block !== undefined) {
      const literalEnd = block.end
      const group = lines.slice(index, literalEnd + 1)
      const raw = group
        .map((entry, at) => (at === group.length - 1 ? entry.text : entry.text + entry.terminator))
        .join('')
      const section = parsed.sections.find((entry) => entry.startLine === index)
      blocks.push({
        type: 'kept',
        raw,
        eol: group.at(-1)?.terminator ?? '',
        role: 'literal',
        label: section?.label ?? null,
        kind: section?.kind ?? null,
        ...(block.unclosed ? { unclosed: true } : {}),
      })
      index = literalEnd
      continue
    }
    const chartLine = parsed.chartLines[index]
    const fullText = parsed.lines[index]?.text ?? line.text
    if (chartLine?.kind === 'blank' || chartLine?.kind === 'lyrics') {
      const content = lyricContent(line.text)
      if (content !== null && (chartLine.kind === 'blank' || parserAgrees(chartLine, content))) {
        blocks.push({ type: 'lyric', eol: line.terminator, content })
        continue
      }
    }
    const kept =
      chartLine?.kind === 'lyrics' ||
      chartLine?.kind === 'unreadable' ||
      chartLine?.kind === 'blank'
        ? { role: 'custom' as const, label: null, kind: null }
        : keptLine(parsed, index, fullText, commentHeadings)
    if (kept.role === 'custom') hasCustom = true
    blocks.push({ type: 'kept', raw: line.text, eol: line.terminator, ...kept })
  }
  return { bom, eol, blocks, hasCustom }
}

/** A projection back to text: exactly the source it came from (§3.3 invariant 1). */
export function blocksText(projection: Pick<Projection, 'bom' | 'eol' | 'blocks'>): string {
  const { blocks } = projection
  const text = blocks
    .map((block, index) => {
      const body =
        block.type === 'kept'
          ? block.raw
          : block.content
              .map((inline) => (inline.type === 'text' ? inline.text : `[${inline.inner}]`))
              .join('')
      if (index === blocks.length - 1) return body
      return body + (block.eol === '' ? projection.eol : block.eol)
    })
    .join('')
  return projection.bom ? BOM + text : text
}

/** How many source lines a block stands for. */
export function lineCount(block: Block): number {
  if (block.type === 'lyric') return 1
  return block.raw.split(/\r\n|\r|\n/).length
}
