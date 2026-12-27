/**
 * The music engine's public surface (PLAN.md §2). Other code imports `@/music` only; the lint
 * rules in eslint.config.ts reject deep imports and keep Tonal inside this folder.
 */
export { parseChart } from './parse/parse-chart'
export {
  chordText,
  layoutChart,
  type ChartLayout,
  type ChartNotice,
  type DisplayChord,
  type DisplayOptions,
  type Gap,
  type LayoutBlock,
  type LayoutLine,
  type Segment,
  type Unit,
} from './layout/layout-chart'
export {
  transposeSource,
  type TransposeSourceRefusal,
  type TransposeSourceResult,
} from './source/transpose-source'
export { analyzeChord } from './theory/chord-symbol'
export { capoForShapes, shapeChord, shapeKey } from './theory/capo'
export { formatKey, parseKey } from './theory/keys'
export {
  formatChordInNotation,
  formatKeyInNotation,
  type NotationFormatResult,
} from './theory/notation'
export {
  scaleNotes,
  suggestChords,
  type ChordSuggestion,
  type SuggestionResult,
} from './theory/suggestions'
export { planTransposition, type TransposeRequest } from './theory/transpose'
export { guitar, type GuitarDiagram } from './instruments/guitar/adapter'
export {
  analyzeChordForCustom,
  extractChordDefinitions,
  parseDefineDirective,
  type CustomChordDefinition,
  type ExtractedChordDefinitions,
  type ParseDefineResult,
} from './instruments/guitar/define'
export { ukulele, type UkuleleDiagram, type UkuleleFrets } from './instruments/ukulele/adapter'
export { bass, type BassDiagram, type BassFrets } from './instruments/bass/adapter'
export { piano, type PianoDiagram, type PianoKey } from './instruments/piano/adapter'
export type { InstrumentAdapter, InstrumentContext, Unavailable } from './instruments/types'
export {
  INSTRUMENTS,
  instrumentSupportsCapo,
  isInstrumentId,
  type InstrumentId,
} from './source/instrument-types'
export { MAX_CHART_CHARS } from './limits'
export {
  formatKeyLabelInNotation,
  isNotationSystem,
  NOTATION_SYSTEMS,
  type NotationSystem,
} from './source/notation-types'
export { normalizeSolfegeKey } from './source/key-grammar'
export {
  canApplyAccidental,
  canonicalKeyForChroma,
  formatNaturalLetterInNotation,
  formatShapeKeyForCapo,
  NATURAL_LETTERS,
  parseLightKey,
  resolveKeyFromLetterAndAccidental,
  shapeKeyLabelForCapo,
  smartCapoOptions,
  type AccidentalMark,
  type LightKey,
  type LightKeyMode,
  type NaturalLetter,
  type SmartCapoOption,
} from './source/key-capo-picker'
export {
  parseCommentSectionHeading,
  SECTION_COMMENT_RE,
  type CommentHeadingLineLike,
} from './source/section-heading'
// The editor (B3 PLAN.md §2.2) reads lines and tokens exactly as the parser does.
export { lexLine, literalLines, type LexToken, type LiteralBlocks } from './source/lexer'
export { splitLines } from './source/lines'
export type * from './types'
