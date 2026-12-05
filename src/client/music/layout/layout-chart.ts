import { shapeChord, shapeKey as shapeKeyOf, assertCapo } from '../theory/capo'
import { inStyle } from '../theory/accidentals'
import {
  moveChord,
  planTransposition,
  type TransposeRequest,
  type TranspositionPlan,
} from '../theory/transpose'
import type {
  ChartIssue,
  ChartLine,
  ChartMetadata,
  ChordSymbol,
  CommentStyle,
  LyricToken,
  MusicKey,
  ParsedChart,
} from '../types'

/**
 * The layout engine (PLAN.md §5), shared by preview (B3) and performance (C1). It is a pure
 * projection: the parsed chart and its source are never changed.
 */

export interface DisplayOptions {
  readonly transpose?: TransposeRequest
  readonly capo?: number
  readonly show?: 'chordsAndLyrics' | 'lyricsOnly'
}

export interface DisplayChord {
  /** What to print above the lyric. */
  readonly text: string
  /** `asWritten`: bracketed text that isn't a chord; `annotation`: a `[*cue]` (§17 AM7). */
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
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'unreadable'; readonly text: string }
  | { readonly kind: 'spacer' }

export interface LayoutBlock {
  /** Section kind (`verse`, `chorus`, …), or `null` outside sections. */
  readonly kind: string | null
  /** The section's own label; `null` means ChartView shows its default heading (§17 AM7). */
  readonly label: string | null
  readonly lines: readonly LayoutLine[]
}

export type ChartNotice =
  'keptAsWritten' | 'linesAsWritten' | 'transposeInstruction' | 'capoHint' | 'gridNotChanged'

export interface ChartLayout {
  readonly metadata: ChartMetadata
  /** The opening key after transposition. */
  readonly soundingKey: MusicKey | null
  /** The key of the shapes, when a capo is set. */
  readonly shapeKey: MusicKey | null
  readonly capo: number
  /** Whether a transposition or capo changes what's shown. */
  readonly changed: boolean
  /** The chart's own `{capo}` suggestion, for the `capoHint` notice. */
  readonly capoHint: number | null
  readonly blocks: readonly LayoutBlock[]
  /** The notices that are true for these options (PLAN.md §5, §17 AM6). */
  readonly notices: readonly ChartNotice[]
  readonly issues: readonly ChartIssue[]
}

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
  const shown = shape ?? sounding
  const text = plan.n === 0 && capo === 0 ? chord.raw : chordText(chord, shown.root, shown.bass)
  return { text, status: 'ok', sounding, shape, regionKey: region.to }
}

const WORDS = /\s+|\S+/g

/**
 * Binds every chord to the word it sits on (PLAN.md §5, Round 1 R6, PR Round 2): `[G] Wait` and
 * `Praise[C] the` bind the chord to the next word; `lyr[D/F#]ics` stays one word; `[G] [C] [D]`
 * gives three chord-only units. A chord after a word's last letter waits for the next text to
 * know which of these it is.
 */
export function buildUnits(
  tokens: readonly LyricToken[],
  mark: (token: Extract<LyricToken, { kind: 'chord' }>) => DisplayChord,
): (Unit | Gap)[] {
  const items: (Unit | Gap)[] = []
  let word: Segment[] | null = null
  /** Chords right after a word's last letter, not yet placed. */
  let trailing: DisplayChord[] = []
  let pending: DisplayChord[] = []
  let pendingGap: string | null = null
  const closeWord = (): void => {
    if (word !== null) items.push({ kind: 'unit', segments: word })
    word = null
  }
  const flushPending = (): void => {
    if (pending.length > 0) {
      items.push({ kind: 'unit', segments: pending.map((m) => ({ mark: m, text: '' })) })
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
    if (token.kind === 'directive') continue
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
          word.push(...marks.slice(0, -1).map((m) => ({ mark: m, text: '' })))
          word.push({ mark: marks[marks.length - 1] ?? null, text: piece })
        } else {
          const last = word[word.length - 1]
          if (last !== undefined) word[word.length - 1] = { ...last, text: last.text + piece }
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
            ? [{ mark: null, text: piece }]
            : [
                ...marks.slice(0, -1).map((m) => ({ mark: m, text: '' })),
                { mark: lastMark, text: piece },
              ]
      }
    }
  }
  if (word !== null && trailing.length > 0) {
    // `word[G]` at the end of a line: the chord sits after the word.
    const closing: Segment[] = word
    closing.push(...trailing.map((m) => ({ mark: m, text: '' })))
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
    const text = item.segments.map((segment) => segment.text).join('')
    if (text === '') continue
    kept.push({ kind: 'unit', segments: [{ mark: null, text }] })
  }
  return kept
}

function lineLayout(
  parsed: ParsedChart,
  line: ChartLine,
  plan: TranspositionPlan,
  capo: number,
  show: 'chordsAndLyrics' | 'lyricsOnly',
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
      const built = buildUnits(line.tokens, (token) => displayChord(token, line.index, plan, capo))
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

export function layoutChart(parsed: ParsedChart, options: DisplayOptions = {}): ChartLayout {
  const capo = options.capo ?? 0
  assertCapo(capo)
  const show = options.show ?? 'chordsAndLyrics'
  const plan = planTransposition(parsed.keyEvents, options.transpose)
  const changed = plan.n !== 0 || capo > 0

  const blocks: LayoutBlock[] = []
  let current: { section: number | null; lines: LayoutLine[] } | null = null
  const closeBlock = (): void => {
    if (current === null) return
    const lines = tidy(current.lines)
    const section = current.section === null ? undefined : parsed.sections[current.section]
    if (lines.length > 0) {
      blocks.push({ kind: section?.kind ?? null, label: section?.label ?? null, lines })
    }
    current = null
  }
  for (const line of parsed.chartLines) {
    if (current === null || current.section !== line.section) {
      closeBlock()
      current = { section: line.section, lines: [] }
    }
    current.lines.push(...lineLayout(parsed, line, plan, capo, show))
  }
  closeBlock()

  const chordTokens = parsed.chartLines.flatMap((line) =>
    line.kind === 'lyrics' ? line.tokens.filter((token) => token.kind === 'chord') : [],
  )
  const notices: ChartNotice[] = []
  if (changed && chordTokens.some((token) => token.chord.kind === 'text'))
    notices.push('keptAsWritten')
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
    changed,
    capoHint: parsed.metadata.capo,
    blocks,
    notices,
    issues: parsed.issues,
  }
}
