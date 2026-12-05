import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ChartLayout, ParsedChart } from '@/music'

const DIR = fileURLToPath(new URL('../../fixtures/chordpro/', import.meta.url))

/** A fixture's exact bytes, decoded as UTF-8 (BOM and line endings kept). */
export function fixture(name: string): string {
  return readFileSync(join(DIR, name), 'utf8')
}

export function fixtureNames(): string[] {
  return readdirSync(DIR).filter((name) => name.endsWith('.chordpro'))
}

/** Every chord shown in a layout, in reading order. */
export function shownChords(layout: ChartLayout): string[] {
  return layout.blocks.flatMap((block) =>
    block.lines.flatMap((line) =>
      line.kind === 'lyrics'
        ? line.items.flatMap((item) =>
            item.kind === 'unit'
              ? item.segments.flatMap((segment) =>
                  segment.mark === null ? [] : [segment.mark.text],
                )
              : [],
          )
        : [],
    ),
  )
}

/** A lyrics line's text with chords removed, gaps included. */
export function lineText(line: ChartLayout['blocks'][number]['lines'][number]): string {
  if (line.kind !== 'lyrics') return ''
  return line.items
    .map((item) =>
      item.kind === 'gap' ? item.text : item.segments.map((segment) => segment.text).join(''),
    )
    .join('')
}

export function issueCodes(parsed: ParsedChart): string[] {
  return parsed.issues.map((issue) => issue.code)
}

export function unreadableLines(parsed: ParsedChart): number[] {
  return parsed.chartLines.flatMap((line) => (line.kind === 'unreadable' ? [line.index] : []))
}

/** Every chord token's text in the parsed chart, in order. */
export function chordTokens(parsed: ParsedChart): string[] {
  return parsed.chartLines.flatMap((line) =>
    line.kind === 'lyrics'
      ? line.tokens.flatMap((token) => (token.kind === 'chord' ? [token.chord.raw] : []))
      : [],
  )
}
