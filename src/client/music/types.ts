/**
 * Types shared by the music engine (PLAN.md §3–§7). Line indexes are 0-based; offsets are UTF-16
 * code units, relative to the line unless a name says otherwise.
 */

export type KeyMode = 'major' | 'minor'

/** A musical key. `tonic` is an ASCII note name (`Bb`, `F#`). */
export interface MusicKey {
  readonly tonic: string
  readonly mode: KeyMode
}

export type AccidentalStyle = 'ascii' | 'unicode'

/** The chord's quality as Tonal understands it, from the normalised suffix (never the bass). */
export interface ChordQuality {
  /** Tonal interval names in chord order, e.g. `['1P', '3M', '5P', '7m']`. */
  readonly intervals: readonly string[]
  /** The diagram family (PLAN.md §7.1), or `null` when no instrument rule covers it. */
  readonly family: QualityFamily | null
}

export const QUALITY_FAMILIES = [
  'maj',
  'm',
  '5',
  'sus2',
  'sus4',
  '7',
  'maj7',
  'm7',
  '7sus4',
  '6',
  'm6',
  'add9',
  '9',
  'm7b5',
  'dim',
  'dim7',
  'aug',
] as const

export type QualityFamily = (typeof QUALITY_FAMILIES)[number]

/** A chord token the engine can transpose (PLAN.md §4.1, §17 AM3). */
export interface ChordSymbol {
  readonly kind: 'chord'
  /** The token as written, without brackets or surrounding spaces. */
  readonly raw: string
  /** ASCII root, e.g. `F#`. */
  readonly root: string
  /** Where the root ends in `raw`. */
  readonly rootEnd: number
  /** The suffix exactly as written, e.g. `7(b9)`. */
  readonly suffix: string
  /** ASCII slash bass, or `null`. */
  readonly bass: string | null
  /** Where the bass note starts in `raw`, or `null`. */
  readonly bassStart: number | null
  readonly style: AccidentalStyle
  /** `null` when the suffix is chord-shaped but Tonal doesn't know it (`unrecognizedQuality`). */
  readonly quality: ChordQuality | null
}

export interface NoChord {
  readonly kind: 'noChord'
  readonly raw: string
}

/** Bracketed text that isn't a chord: kept as written, never transposed. */
export interface TextToken {
  readonly kind: 'text'
  readonly raw: string
}

export type ChordAnalysis = ChordSymbol | NoChord | TextToken

export type ChartIssueCode =
  | 'tooLarge'
  | 'unreadable'
  | 'unreadableLine'
  | 'structureMismatch'
  | 'sectionMismatch'
  | 'unclosedBlock'
  | 'unsupportedChord'
  | 'unrecognizedQuality'
  | 'solfegeChords'
  | 'invalidKey'
  | 'invalidCapo'
  | 'transposeInstruction'
  | 'capoHint'

export interface ChartIssue {
  readonly code: ChartIssueCode
  /** 0-based line index, or `null` for the whole chart. */
  readonly line: number | null
  /** The token or value involved, when there is one. */
  readonly text?: string
}

export type LineTerminator = '' | '\n' | '\r\n' | '\r'

export interface SourceLine {
  readonly text: string
  readonly terminator: LineTerminator
  /** Offset of the line's first character in the source. */
  readonly start: number
}

export type DirectiveKind =
  | 'metadata'
  | 'key'
  | 'sectionStart'
  | 'sectionEnd'
  | 'comment'
  | 'chorusRecall'
  | 'transposeInstruction'
  | 'capoHint'
  | 'kept'

export type CommentStyle = 'plain' | 'italic' | 'box' | 'highlight'

/** One directive, wherever it appears (PLAN.md §3.3). */
export interface DirectiveRef {
  readonly line: number
  /** Span of `{…}` in the line. */
  readonly start: number
  readonly end: number
  /** Normalised name (`soc` → `start_of_chorus`, `meta: language` → `language`). */
  readonly name: string
  readonly originalName: string
  readonly value: string
  /** Span of the value in the line (for `{meta: key G}`, just `G`; §17 AM8). */
  readonly valueStart: number
  readonly valueEnd: number
  readonly attributes: Readonly<Record<string, string>>
  readonly selector: string | null
  readonly kind: DirectiveKind
  readonly known: boolean
  /** Only on `comment` directives. */
  readonly commentStyle?: CommentStyle
}

export type LyricToken =
  | { readonly kind: 'text'; readonly text: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'chord'
      readonly chord: ChordAnalysis
      /** Span of `[…]` in the line. */
      readonly start: number
      readonly end: number
      /** Where `chord.raw` starts in the line. */
      readonly rawStart: number
    }
  | {
      readonly kind: 'annotation'
      readonly text: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: 'directive'
      readonly directive: number
      readonly start: number
      readonly end: number
    }
  /** A `#` comment to the end of the line: shown as written, never read for chords. */
  | {
      readonly kind: 'comment'
      readonly text: string
      readonly start: number
      readonly end: number
    }

interface LineBase {
  readonly index: number
  /** Index into `ParsedChart.sections`, or `null` outside any section. */
  readonly section: number | null
}

export type ChartLine =
  | (LineBase & { readonly kind: 'lyrics'; readonly tokens: readonly LyricToken[] })
  | (LineBase & { readonly kind: 'directive'; readonly directives: readonly number[] })
  | (LineBase & { readonly kind: 'comment' })
  | (LineBase & { readonly kind: 'literal'; readonly text: string })
  | (LineBase & { readonly kind: 'blank' })
  | (LineBase & { readonly kind: 'unreadable'; readonly text: string })

export interface ChartSection {
  /** `verse`, `chorus`, `bridge`, `tab`, `grid`, … (any `start_of_X`). */
  readonly kind: string
  /** The section's own label, or `null` (ChartView then shows a default heading; §17 AM7). */
  readonly label: string | null
  readonly startLine: number
  readonly endLine: number
}

/** A key change at a position (PLAN.md §4.3). `key` is `null` when the value can't be read. */
export interface KeyEvent {
  readonly line: number
  readonly offset: number
  readonly directive: number
  readonly key: MusicKey | null
  /** Where the tonic sits in the line, for rewriting it (§6). */
  readonly tonicStart: number
  readonly tonicEnd: number
}

export interface ChartMetadata {
  readonly title: readonly string[]
  readonly subtitle: readonly string[]
  readonly artist: readonly string[]
  readonly composer: readonly string[]
  readonly lyricist: readonly string[]
  readonly album: readonly string[]
  readonly year: readonly string[]
  readonly duration: readonly string[]
  readonly copyright: readonly string[]
  /** The first key event's key (the sounding key). */
  readonly key: MusicKey | null
  readonly tempo: string | null
  readonly tempoBpm: number | null
  readonly time: string | null
  /** The chart's own capo suggestion; never applied (§14 A1). */
  readonly capo: number | null
  readonly language: string | null
  readonly custom: Readonly<Record<string, readonly string[]>>
}

export interface ParsedChart {
  /** The exact input. */
  readonly source: string
  readonly mode: 'structured' | 'raw'
  readonly lines: readonly SourceLine[]
  readonly chartLines: readonly ChartLine[]
  readonly sections: readonly ChartSection[]
  readonly directives: readonly DirectiveRef[]
  readonly keyEvents: readonly KeyEvent[]
  readonly metadata: ChartMetadata
  readonly issues: readonly ChartIssue[]
}
