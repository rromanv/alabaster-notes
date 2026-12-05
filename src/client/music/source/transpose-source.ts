import { chordText } from '../layout/layout-chart'
import { inStyle, styleOf, toAscii } from '../theory/accidentals'
import { analyzeToken } from '../theory/chord-symbol'
import { chromaOf } from '../theory/keys'
import { moveChord, planTransposition, type TransposeRequest } from '../theory/transpose'
import type { ParsedChart } from '../types'

export type TransposeSourceRefusal =
  | 'unreadable'
  | 'unclosedBlock'
  | 'ambiguousChord'
  | 'transposeInstruction'
  | 'chordGrid'
  | 'conditionalKey'
  | 'invalidKey'
  | 'noKey'
  | 'modeMismatch'

export type TransposeSourceResult =
  | {
      readonly ok: true
      readonly text: string
      /** How many roots, basses and key values were rewritten. */
      readonly changed: number
      /** Bracketed text left as written because it isn't a chord (§17 AM3). */
      readonly keptAsWritten: readonly string[]
    }
  | { readonly ok: false; readonly reason: TransposeSourceRefusal }

interface Edit {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** Why a rewrite would be partial or unsafe (PLAN.md §6, §17 AM3), or `null` if it's safe. */
function refusal(parsed: ParsedChart): TransposeSourceRefusal | null {
  if (parsed.mode === 'raw' || parsed.chartLines.some((line) => line.kind === 'unreadable')) {
    return 'unreadable'
  }
  // A literal block left open hides everything after it from the rewrite (PR Round 2).
  if (parsed.issues.some((issue) => issue.code === 'unclosedBlock')) return 'unclosedBlock'
  if (parsed.directives.some((directive) => directive.kind === 'transposeInstruction')) {
    return 'transposeInstruction'
  }
  if (parsed.sections.some((section) => section.kind === 'grid')) return 'chordGrid'
  if (
    parsed.directives.some((directive) => directive.name === 'key' && directive.selector !== null)
  ) {
    return 'conditionalKey'
  }
  if (parsed.keyEvents.some((event) => event.key === null)) return 'invalidKey'
  return null
}

/**
 * Writes a transposed copy of the source for an explicit "save as new arrangement" (PLAN.md §6).
 * Only chord roots, slash basses and key tonics change; every other byte stays as written. It
 * refuses whenever the result could be partly transposed.
 */
export function transposeSource(
  parsed: ParsedChart,
  request: TransposeRequest,
): TransposeSourceResult {
  let plan
  try {
    plan = planTransposition(parsed.keyEvents, request)
  } catch (error) {
    if (
      error instanceof RangeError &&
      (error.message === 'noKey' || error.message === 'modeMismatch')
    ) {
      return { ok: false, reason: error.message }
    }
    throw error
  }
  const keptAsWritten = parsed.chartLines.flatMap((line) =>
    line.kind === 'lyrics'
      ? line.tokens.flatMap((token) =>
          token.kind === 'chord' && token.chord.kind === 'text' ? [token.chord.raw] : [],
        )
      : [],
  )
  if (plan.n === 0) return { ok: true, text: parsed.source, changed: 0, keptAsWritten }
  const refused = refusal(parsed)
  if (refused !== null) return { ok: false, reason: refused }

  const edits: Edit[] = []
  for (const line of parsed.chartLines) {
    if (line.kind !== 'lyrics') continue
    const lineStart = parsed.lines[line.index]?.start ?? 0
    for (const token of line.tokens) {
      if (token.kind !== 'chord' || token.chord.kind !== 'chord') continue
      const chord = token.chord
      const region = plan.regionAt(line.index, token.start)
      const moved = moveChord(chord, plan.n, region.from, region.to)
      // The new token must read back as the chord meant: `F#b9sus` up one would be `Gb9sus`,
      // which reads as G-flat (PR Round 3). Refuse rather than save a different chord.
      const reread = analyzeToken(chordText(chord, moved.root, moved.bass))
      if (
        reread.kind !== 'chord' ||
        chromaOf(reread.root) !== chromaOf(moved.root) ||
        reread.suffix !== chord.suffix ||
        (reread.bass === null ? null : chromaOf(reread.bass)) !==
          (moved.bass === null ? null : chromaOf(moved.bass))
      ) {
        return { ok: false, reason: 'ambiguousChord' }
      }
      const at = lineStart + token.rawStart
      edits.push({ start: at, end: at + chord.rootEnd, text: inStyle(moved.root, chord.style) })
      if (chord.bassStart !== null && moved.bass !== null) {
        edits.push({
          start: at + chord.bassStart,
          end: at + chord.raw.length,
          text: inStyle(moved.bass, chord.style),
        })
      }
    }
  }
  for (const event of parsed.keyEvents) {
    const target = plan.target(event.key)
    const lineStart = parsed.lines[event.line]?.start ?? 0
    if (target === null) continue
    const original = parsed.source.slice(lineStart + event.tonicStart, lineStart + event.tonicEnd)
    edits.push({
      start: lineStart + event.tonicStart,
      end: lineStart + event.tonicEnd,
      text: inStyle(toAscii(target.tonic), styleOf(original)),
    })
  }
  edits.sort((a, b) => b.start - a.start)
  let text = parsed.source
  for (const edit of edits) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
  return { ok: true, text, changed: edits.length, keptAsWritten }
}
