import { shapeChord, shapeKey as shapeKeyOf, assertCapo } from '../theory/capo'
import { inStyle } from '../theory/accidentals'
import { formatChordInNotation } from '../theory/notation'
import {
  moveChord,
  planTransposition,
  type TransposeRequest,
  type TranspositionPlan,
} from '../theory/transpose'
import type { NotationSystem } from '../source/notation-types'
import { parseCommentSectionHeading } from '../source/section-heading'
import type {
  ChartIssue,
  ChartLine,
  ChartMetadata,
  ChordSymbol,
  CommentStyle,
  DirectiveRef,
  LyricToken,
  MusicKey,
  ParsedChart,
} from '../types'

/**
 * The layout engine (PLAN.md §5, E4 §3.4), shared by preview, song view, print, and performance.
 * It is a pure, instrument-agnostic projection: the parsed chart and its source are never changed.
 */

export interface DisplayOptions {
  readonly transpose?: TransposeRequest
  readonly capo?: number
  readonly show?: 'chordsAndLyrics' | 'lyricsOnly'
  readonly notation?: NotationSystem
}

export interface DisplayChord {
  /** What to print above the lyric. */
  readonly text: string
  /** `asWritten`: bracketed text that isn't a chord (or unsupported Roman quality); `annotation`: `[*cue]`. */
  readonly status: 'ok' | 'asWritten' | 'noChord' | 'annotation'
  /** The sounding chord after transposition (`raw` is still the source token). */
  readonly sounding: ChordSymbol | null
  /** The shape to play with the capo, when a capo is set. */
  readonly shape: ChordSymbol | null
  /** The key in effect here after transposition, for instrument adapters. */
  readonly regionKey: MusicKey | null
}

export interface Segment {
  readonly mark: DisplayChord | null
  readonly text: string
  /** True when enclosed by an inline `{soh}…{eoh}` highlight pair on a lyric line. */
  readonly highlighted?: boolean
}

/** The unbreakable thing a chord sits on: one word, or a run of chords with no word. */
export interface Unit {
  readonly kind: 'unit'
  readonly segments: readonly Segment[]
}

/** Whitespace between units, exactly as in the source. Lines wrap only here. */
export interface Gap {
  readonly kind: 'gap'
  readonly text: string
}

export type LayoutLine =
  | { readonly kind: 'lyrics'; readonly items: readonly (Unit | Gap)[] }
  | { readonly kind: 'comment'; readonly style: CommentStyle; readonly text: string }
  | { readonly kind: 'chorusRecall'; readonly label: string | null }
  | {
      readonly kind: 'vocalCue'
      readonly label: string | null
      readonly lines: readonly LayoutLine[]
    }
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'unreadable'; readonly text: string }
  | { readonly kind: 'spacer' }

export interface LayoutBlock {
  /** Section kind (`verse`, `chorus`, `harmony`, …), or `null` outside sections. */
  readonly kind: string | null
  /** The section's own label; `null` means ChartView shows its default heading (§17 AM7). */
  readonly label: string | null
  /** True when expanded from a `{chorus}` recall directive (EDT-11). */
  readonly recalled?: boolean
  /** True for the leading pre-lyric `{comment}` setup banner (EDT-11). */
  readonly setup?: boolean
  readonly lines: readonly LayoutLine[]
}

export type ChartNotice =
  | 'keptAsWritten'
  | 'linesAsWritten'
  | 'transposeInstruction'
  | 'capoHint'
  | 'gridNotChanged'
  | 'notationNeedsKey'
  | 'notationUnsupportedQuality'

export interface ChartLayout {
  readonly metadata: ChartMetadata
  /** The opening key after transposition. */
  readonly soundingKey: MusicKey | null
  /** The key of the shapes, when a capo is set. */
  readonly shapeKey: MusicKey | null
  readonly capo: number
  /** Active display notation system (`english` by default). */
  readonly notation: NotationSystem
  /** Whether a transposition or capo changes what's shown. */
  readonly changed: boolean
  /** The chart's own `{capo}` suggestion, for the `capoHint` notice. */
  readonly capoHint: number | null
  readonly blocks: readonly LayoutBlock[]
  /** The notices that are true for these options (PLAN.md §5, §17 AM6). */
  readonly notices: readonly ChartNotice[]
  readonly issues: readonly ChartIssue[]
}

interface NotationFlags {
  needsKey: boolean
  unsupportedQuality: boolean
}

const MAX_CHORUS_RECALLS = 32
const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i

/** A chord's text with a new root and bass; the suffix and separators stay as written. */
export function chordText(chord: ChordSymbol, root: string, bass: string | null): string {
  const middle = chord.raw.slice(chord.rootEnd, chord.bassStart ?? chord.raw.length)
  const bassText = bass === null ? '' : inStyle(bass, chord.style)
  return `${inStyle(root, chord.style)}${middle}${bassText}`
}

function displayChord(
  token: Extract<LyricToken, { kind: 'chord' }>,
  line: number,
  plan: TranspositionPlan,
  capo: number,
  notation: NotationSystem,
  flags: NotationFlags,
): DisplayChord {
  const { chord } = token
  const region = plan.regionAt(line, token.start)
  if (chord.kind !== 'chord') {
    return {
      text: chord.raw,
      status: chord.kind === 'noChord' ? 'noChord' : 'asWritten',
      sounding: null,
      shape: null,
      regionKey: region.to,
    }
  }
  const moved = moveChord(chord, plan.n, region.from, region.to)
  const sounding: ChordSymbol = { ...chord, root: moved.root, bass: moved.bass }
  const shape = capo === 0 ? null : shapeChord(sounding, capo, region.to)
  const formatted = formatChordInNotation(sounding, shape, region.to, notation, {
    unchanged: plan.n === 0 && capo === 0,
  })
  if (formatted.fallback === 'needsKey') flags.needsKey = true
  if (formatted.fallback === 'unsupportedQuality') flags.unsupportedQuality = true
  return {
    text: formatted.text,
    status: formatted.fallback === 'unsupportedQuality' ? 'asWritten' : 'ok',
    sounding,
    shape,
    regionKey: region.to,
  }
}

const WORDS = /\s+|\S+/g

/**
 * Binds every chord to the word it sits on (PLAN.md §5, Round 1 R6, PR Round 2): `[G] Wait` and
 * `Praise[C] the` bind the chord to the next word; `lyr[D/F#]ics` stays one word; `[G] [C] [D]`
 * gives three chord-only units. Inline `{soh}…{eoh}` directives tag enclosed lyric segments with
 * `highlighted: true` when `directives` is supplied.
 */
export function buildUnits(
  tokens: readonly LyricToken[],
  mark: (token: Extract<LyricToken, { kind: 'chord' }>) => DisplayChord,
  directives?: readonly DirectiveRef[],
): (Unit | Gap)[] {
  const items: (Unit | Gap)[] = []
  let word: Segment[] | null = null
  /** Chords right after a word's last letter, not yet placed. */
  let trailing: DisplayChord[] = []
  let pending: DisplayChord[] = []
  let pendingGap: string | null = null
  let highlighted = false
  const makeSegment = (m: DisplayChord | null, text: string): Segment =>
    highlighted ? { mark: m, text, highlighted: true } : { mark: m, text }
  const closeWord = (): void => {
    if (word !== null) items.push({ kind: 'unit', segments: word })
    word = null
  }
  const flushPending = (): void => {
    if (pending.length > 0) {
      items.push({ kind: 'unit', segments: pending.map((m) => makeSegment(m, '')) })
      pending = []
    }
    if (pendingGap !== null) items.push({ kind: 'gap', text: pendingGap })
    pendingGap = null
  }
  const addMark = (display: DisplayChord): void => {
    if (word !== null) {
      trailing.push(display)
      return
    }
    if (pendingGap !== null) flushPending()
    pending.push(display)
  }
  for (const token of tokens) {
    if (token.kind === 'directive') {
      const directive = directives?.[token.directive]
      if (directive !== undefined && directive.selector === null) {
        if (directive.name === 'start_of_harmony') highlighted = true
        else if (directive.name === 'end_of_harmony') highlighted = false
      }
      continue
    }
    if (token.kind === 'chord') {
      addMark(mark(token))
      continue
    }
    if (token.kind === 'annotation') {
      addMark({
        text: token.text,
        status: 'annotation',
        sounding: null,
        shape: null,
        regionKey: null,
      })
      continue
    }
    // Text, or a trailing `# comment`, which reads as plain words: shown, never chords.
    for (const match of token.text.matchAll(WORDS)) {
      const piece = match[0]
      if (/^\s/.test(piece)) {
        closeWord()
        if (trailing.length > 0) {
          // `Praise[C] the`: the chord goes with the next word.
          pending = trailing
          trailing = []
        }
        if (pending.length > 0) pendingGap = (pendingGap ?? '') + piece
        else items.push({ kind: 'gap', text: piece })
      } else if (word !== null) {
        if (trailing.length > 0) {
          // `lyr[D/F#]ics`: a chord inside the word.
          const marks = trailing
          trailing = []
          word.push(...marks.slice(0, -1).map((m) => makeSegment(m, '')))
          word.push(makeSegment(marks[marks.length - 1] ?? null, piece))
        } else {
          const last = word[word.length - 1]
          const lastHighlighted = last?.highlighted === true
          if (last !== undefined && lastHighlighted === highlighted) {
            word[word.length - 1] = { ...last, text: last.text + piece }
          } else {
            word.push(makeSegment(null, piece))
          }
        }
      } else {
        // A word: pending chords bind to it, the last one sitting on its first letter.
        if (pendingGap !== null) items.push({ kind: 'gap', text: pendingGap })
        pendingGap = null
        const marks = pending
        pending = []
        const lastMark = marks[marks.length - 1]
        word =
          lastMark === undefined
            ? [makeSegment(null, piece)]
            : [...marks.slice(0, -1).map((m) => makeSegment(m, '')), makeSegment(lastMark, piece)]
      }
    }
  }
  if (word !== null && trailing.length > 0) {
    // `word[G]` at the end of a line: the chord sits after the word.
    const closing: Segment[] = word
    closing.push(...trailing.map((m) => makeSegment(m, '')))
    trailing = []
  }
  closeWord()
  flushPending()
  return items
}

/** `lyricsOnly`: no chords or chord-only units; leading whitespace trimmed (PLAN.md §5). */
function lyricsOnly(items: readonly (Unit | Gap)[]): (Unit | Gap)[] {
  const kept: (Unit | Gap)[] = []
  for (const item of items) {
    if (item.kind === 'gap') {
      const previous = kept[kept.length - 1]
      if (previous === undefined) continue
      if (previous.kind === 'gap')
        kept[kept.length - 1] = { kind: 'gap', text: previous.text + item.text }
      else kept.push(item)
      continue
    }
    const textSegments: Segment[] = []
    for (const segment of item.segments) {
      if (segment.text === '') continue
      const prev = textSegments[textSegments.length - 1]
      if (prev !== undefined && (prev.highlighted === true) === (segment.highlighted === true)) {
        textSegments[textSegments.length - 1] = { ...prev, text: prev.text + segment.text }
      } else {
        textSegments.push(
          segment.highlighted
            ? { mark: null, text: segment.text, highlighted: true }
            : { mark: null, text: segment.text },
        )
      }
    }
    if (textSegments.length === 0) continue
    kept.push({ kind: 'unit', segments: textSegments })
  }
  return kept
}

function lineLayout(
  parsed: ParsedChart,
  line: ChartLine,
  plan: TranspositionPlan,
  capo: number,
  show: 'chordsAndLyrics' | 'lyricsOnly',
  notation: NotationSystem,
  flags: NotationFlags,
): LayoutLine[] {
  switch (line.kind) {
    case 'blank':
      return [{ kind: 'spacer' }]
    case 'comment':
      return []
    case 'literal':
      return [{ kind: 'literal', text: line.text }]
    case 'unreadable':
      return [{ kind: 'unreadable', text: line.text }]
    case 'directive':
      return line.directives.flatMap((index): LayoutLine[] => {
        const directive = parsed.directives[index]
        if (directive?.kind === 'comment') {
          return [
            { kind: 'comment', style: directive.commentStyle ?? 'plain', text: directive.value },
          ]
        }
        if (directive?.kind === 'chorusRecall') {
          return [{ kind: 'chorusRecall', label: directive.value === '' ? null : directive.value }]
        }
        return []
      })
    case 'lyrics': {
      const built = buildUnits(
        line.tokens,
        (token) => displayChord(token, line.index, plan, capo, notation, flags),
        parsed.directives,
      )
      const items = show === 'lyricsOnly' ? lyricsOnly(built) : built
      const inlineComments = line.tokens.flatMap((token): LayoutLine[] => {
        if (token.kind !== 'directive') return []
        const directive = parsed.directives[token.directive]
        return directive?.kind === 'comment'
          ? [{ kind: 'comment', style: directive.commentStyle ?? 'plain', text: directive.value }]
          : []
      })
      const lyrics: LayoutLine[] = items.some((item) => item.kind === 'unit')
        ? [{ kind: 'lyrics', items }]
        : []
      return [...lyrics, ...inlineComments]
    }
  }
}

function tidy(lines: readonly LayoutLine[]): LayoutLine[] {
  const out: LayoutLine[] = []
  for (const line of lines) {
    if (line.kind === 'spacer' && (out.length === 0 || out[out.length - 1]?.kind === 'spacer'))
      continue
    out.push(line)
  }
  while (out[out.length - 1]?.kind === 'spacer') out.pop()
  return out
}

function harmonyCueLabel(directive: DirectiveRef): string | null {
  const raw = directive.value !== '' ? directive.value : (directive.attributes.label ?? '')
  return raw === '' || HEX_COLOR_RE.test(raw) ? null : raw
}

export function layoutChart(parsed: ParsedChart, options: DisplayOptions = {}): ChartLayout {
  const capo = options.capo ?? 0
  assertCapo(capo)
  const show = options.show ?? 'chordsAndLyrics'
  const notation: NotationSystem = options.notation ?? 'english'
  const plan = planTransposition(parsed.keyEvents, options.transpose)
  const changed = plan.n !== 0 || capo > 0
  const flags: NotationFlags = { needsKey: false, unsupportedQuality: false }

  const blocks: LayoutBlock[] = []
  let current: { section: number | null; lines: LayoutLine[] } | null = null
  let activeCue: { readonly label: string | null; readonly lines: LayoutLine[] } | null = null
  const recallState: {
    lastChorus: { readonly label: string | null; readonly lines: readonly LayoutLine[] } | null
  } = { lastChorus: null }
  let recallCount = 0
  let seenBody = false
  const setupLines: LayoutLine[] = []

  const flushSetup = (): void => {
    if (setupLines.length > 0) {
      blocks.push({ kind: null, label: null, setup: true, lines: [...setupLines] })
      setupLines.length = 0
    }
  }

  const flushActiveCue = (): void => {
    if (activeCue === null || current === null) return
    const cueLines = tidy(activeCue.lines)
    if (cueLines.length > 0) {
      current.lines.push({ kind: 'vocalCue', label: activeCue.label, lines: cueLines })
    }
    activeCue = null
  }

  const closeBlock = (): void => {
    if (current === null) return
    flushActiveCue()
    const lines = tidy(current.lines)
    const section = current.section === null ? undefined : parsed.sections[current.section]
    if (lines.length > 0) {
      if (section?.kind === 'chorus' && lines.some((l) => l.kind !== 'spacer')) {
        recallState.lastChorus = { label: section.label, lines }
      }
      blocks.push({ kind: section?.kind ?? null, label: section?.label ?? null, lines })
    }
    current = null
  }

  for (const line of parsed.chartLines) {
    // Pre-lyric setup banner collection: standalone non-heading comments before any body content.
    if (!seenBody) {
      if (line.section === null && (line.kind === 'blank' || line.kind === 'comment')) {
        continue
      }
      if (line.section === null && line.kind === 'directive') {
        const produced = lineLayout(parsed, line, plan, capo, show, notation, flags)
        if (produced.length === 0) continue
        const allSetupComments = produced.every(
          (entry) => entry.kind === 'comment' && parseCommentSectionHeading(entry) === null,
        )
        if (allSetupComments) {
          setupLines.push(...produced)
          continue
        }
      }
      flushSetup()
      seenBody = true
    }

    // Standalone `{chorus}` recall outside any section expands the most recent chorus block.
    if (line.section === null && line.kind === 'directive' && line.directives.length === 1) {
      const directive = parsed.directives[line.directives[0] ?? -1]
      if (directive?.kind === 'chorusRecall') {
        if (current !== null && current.section !== null) closeBlock()
        const recalled = recallState.lastChorus
        if (recalled !== null && recallCount < MAX_CHORUS_RECALLS) {
          closeBlock()
          recallCount += 1
          blocks.push({
            kind: 'chorus',
            label: directive.value !== '' ? directive.value : recalled.label,
            recalled: true,
            lines: recalled.lines,
          })
          continue
        }
      }
    }

    if (current === null || current.section !== line.section) {
      closeBlock()
      current = { section: line.section, lines: [] }
    }

    // Nested standalone `{soh}…{eoh}` inside a non-harmony section buffers a vocalCue callout.
    const parentSection = line.section === null ? undefined : parsed.sections[line.section]
    if (
      parentSection !== undefined &&
      parentSection.kind !== 'harmony' &&
      line.kind === 'directive' &&
      line.directives.length === 1
    ) {
      const directive = parsed.directives[line.directives[0] ?? -1]
      if (directive?.kind === 'sectionStart' && directive.name === 'start_of_harmony') {
        flushActiveCue()
        activeCue = { label: harmonyCueLabel(directive), lines: [] }
        continue
      }
      if (directive?.kind === 'sectionEnd' && directive.name === 'end_of_harmony') {
        flushActiveCue()
        continue
      }
    }

    const produced = lineLayout(parsed, line, plan, capo, show, notation, flags)
    if (activeCue !== null) {
      activeCue.lines.push(...produced)
    } else {
      current.lines.push(...produced)
    }
  }
  closeBlock()
  flushSetup()

  const chordTokens = parsed.chartLines.flatMap((line) =>
    line.kind === 'lyrics' ? line.tokens.filter((token) => token.kind === 'chord') : [],
  )
  const notices: ChartNotice[] = []
  if (
    (changed || notation !== 'english') &&
    chordTokens.some((token) => token.chord.kind === 'text')
  )
    notices.push('keptAsWritten')
  if (flags.needsKey) notices.push('notationNeedsKey')
  if (flags.unsupportedQuality) notices.push('notationUnsupportedQuality')
  if (parsed.mode === 'raw' || parsed.chartLines.some((line) => line.kind === 'unreadable')) {
    notices.push('linesAsWritten')
  }
  if (parsed.directives.some((directive) => directive.kind === 'transposeInstruction')) {
    notices.push('transposeInstruction')
  }
  if (parsed.metadata.capo !== null && parsed.metadata.capo > 0) notices.push('capoHint')
  if (changed && parsed.sections.some((section) => section.kind === 'grid'))
    notices.push('gridNotChanged')

  const soundingKey = plan.target(plan.opening)
  return {
    metadata: parsed.metadata,
    soundingKey,
    shapeKey: capo > 0 ? shapeKeyOf(soundingKey, capo) : null,
    capo,
    notation,
    changed,
    capoHint: parsed.metadata.capo,
    blocks,
    notices,
    issues: parsed.issues,
  }
}
