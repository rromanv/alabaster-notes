import { format, t } from '@/copy/en'
import type { ChartIssue, ParsedChart } from '@/music'

/**
 * Validation (B3 PLAN.md §4.3, §18 AM10): every issue the parser reports, in plain words. An
 * issue on a line is placed by that line's offset in the text (never by a CodeMirror line
 * number); a chart-wide one has no place and is listed as such.
 */
export interface ChartProblem {
  readonly code: ChartIssue['code']
  /** 0-based source line, or `null` for the whole chart. */
  readonly line: number | null
  /** Offsets in the text, when the issue has a line. */
  readonly from: number | null
  readonly to: number | null
  readonly severity: 'warning' | 'info'
  readonly message: string
}

const WARNINGS = new Set([
  'unreadableLine',
  'sectionMismatch',
  'unclosedBlock',
  'invalidKey',
  'invalidCapo',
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

export function chartProblems(parsed: ParsedChart): ChartProblem[] {
  return parsed.issues.map((issue) => {
    const severity = WARNINGS.has(issue.code) ? 'warning' : 'info'
    const line = issue.line === null ? undefined : parsed.lines[issue.line]
    if (issue.line === null || line === undefined) {
      return {
        code: issue.code,
        line: null,
        from: null,
        to: null,
        severity,
        message: messageOf(issue),
      }
    }
    const at = issue.text === undefined || issue.text === '' ? -1 : line.text.indexOf(issue.text)
    const from = at === -1 ? line.start : line.start + at
    const to = at === -1 ? line.start + line.text.length : from + (issue.text?.length ?? 0)
    return { code: issue.code, line: issue.line, from, to, severity, message: messageOf(issue) }
  })
}
