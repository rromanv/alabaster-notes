/**
 * The engine's light entry (B2 PLAN.md §2, §3.4): chart metadata, lyrics and directive edits,
 * built on the lexer alone. It never reaches the full parser or Tonal (a test walks its imports), so
 * the Library screen and every save path can use it without loading the full engine.
 */
export { formatDuration, parseDurationSeconds } from './source/duration'
export {
  DEFAULT_BPM,
  DEFAULT_TIME_SIGNATURE,
  MAX_BPM,
  MIN_BPM,
  STAGE_TIME_SIGNATURES,
  clampBpm,
  parseTempoBpm,
  parseTimeSignature,
  resolveChartTiming,
  stepAccentOf,
  stepDurationSeconds,
  type ChartTiming,
  type StepAccent,
  type TimeSignature,
  type TimeSignatureDenominator,
} from './source/timing'
export {
  lyricsOf,
  readHeader,
  scanSource,
  type ChartHeader,
  type FieldDirective,
  type HeaderField,
  type Scan,
} from './source/header'
export {
  isWritableValue,
  LIST_FIELDS,
  updateDirectives,
  type DirectiveChange,
  type DirectiveOp,
  type EditableField,
  type UpdateResult,
} from './source/directives-edit'
export { isKeyValue, KEY_VALUE, normalizeSolfegeKey } from './source/key-grammar'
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
  INSTRUMENTS,
  instrumentSupportsCapo,
  isInstrumentId,
  type InstrumentId,
} from './source/instrument-types'
export {
  formatKeyLabelInNotation,
  isNotationSystem,
  NOTATION_SYSTEMS,
  type NotationSystem,
} from './source/notation-types'
export {
  parseCommentSectionHeading,
  SECTION_COMMENT_RE,
  type CommentHeadingLineLike,
} from './source/section-heading'
export { MAX_CHART_CHARS } from './limits'
