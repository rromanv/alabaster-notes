import { format, t } from '@/copy/en'
import { extractChordDefinitions, type ChartIssue, type ParsedChart } from '@/music'

/**
 * Validation (B3 PLAN.md §4.3, §18 AM10, E4 §3.5): every issue the parser reports plus invalid
 * `{define}` directives, in plain words. An issue on a line is placed by that line's offset in
 * the text (never by a CodeMirror line number); a chart-wide one has no place and is listed as such.
 */
export type ChartProblemCode = ChartIssue['code'] | 'invalidDefine'

export interface ChartProblem {
  readonly code: ChartProblemCode
  /** 0-based source line, or `null` for the whole chart. */
  readonly line: number | null
  /** Offsets in the text, when the issue has a line. */
  readonly from: number | null
  readonly to: number | null
  readonly severity: 'warning' | 'info'
  readonly message: string
}

const WARNINGS = new Set<ChartProblemCode>([
  'unreadableLine',
  'sectionMismatch',
  'unclosedBlock',
  'invalidKey',
  'invalidCapo',
  'invalidDefine',
  'tooLarge',
  'unreadable',
])

function messageOf(issue: ChartIssue): string {
  const text = issue.text ?? ''
  switch (issue.code) {
    case 'tooLarge':
      return t('lint.tooLarge')
    case 'unreadable':
      return t('lint.unreadable')
    case 'unreadableLine':
      return t('lint.unreadableLine')
    case 'sectionMismatch':
      return t('lint.sectionMismatch')
    case 'unclosedBlock':
      return t('lint.unclosedBlock')
    case 'unsupportedChord':
      return format('lint.unsupportedChord', { text })
    case 'unrecognizedQuality':
      return format('lint.unrecognizedQuality', { text })
    case 'solfegeChords':
      return t('lint.solfegeChords')
    case 'invalidKey':
      return t('lint.invalidKey')
    case 'invalidCapo':
      return t('lint.invalidCapo')
    case 'transposeInstruction':
      return t('lint.transposeInstruction')
    case 'capoHint':
      return format('lint.capoHint', { text })
  }
}

function spanFor(
  parsed: ParsedChart,
  lineIndex: number | null,
  text?: string,
): { readonly from: number | null; readonly to: number | null } {
  const line = lineIndex === null ? undefined : parsed.lines[lineIndex]
  if (lineIndex === null || line === undefined) return { from: null, to: null }
  const at = text === undefined || text === '' ? -1 : line.text.indexOf(text)
  const from = at === -1 ? line.start : line.start + at
  const to = at === -1 ? line.start + line.text.length : from + (text?.length ?? 0)
  return { from, to }
}

export function chartProblems(parsed: ParsedChart): ChartProblem[] {
  const base: ChartProblem[] = parsed.issues.map((issue) => {
    const severity = WARNINGS.has(issue.code) ? 'warning' : 'info'
    const { from, to } = spanFor(parsed, issue.line, issue.text)
    return { code: issue.code, line: issue.line, from, to, severity, message: messageOf(issue) }
  })
  const invalidDefines: ChartProblem[] = extractChordDefinitions(parsed).invalid.map((entry) => {
    const { from, to } = spanFor(parsed, entry.line, entry.text)
    return {
      code: 'invalidDefine',
      line: entry.line,
      from,
      to,
      severity: 'warning',
      message: t('lint.invalidDefine'),
    }
  })
  return [...base, ...invalidDefines]
}
