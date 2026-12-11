import { format, t, type CopyKey } from '@/copy/en'
import { layoutChart, parseChart, type LayoutLine } from '@/music'
import { readHeader } from '@/music/light'

/**
 * Plain-text export: chords above lyrics (B2 PLAN.md §8.2, §17 AM15, BAK-01). Uses the same layout
 * as the chart view, as written. Each chord starts at its anchor's column; when chords would touch,
 * the lyric gets spaces at that anchor, so lyric characters never change and chords never overlap.
 * `#` comment lines are left out, as the chart view leaves them out.
 */
const MARK = /\p{M}/u

function widthOf(text: string): number {
  let width = 0
  for (const char of text) if (!MARK.test(char)) width += 1
  return width
}

const SECTION_NAMES: Readonly<Record<string, CopyKey>> = {
  verse: 'section.verse',
  chorus: 'section.chorus',
  bridge: 'section.bridge',
  harmony: 'section.harmony',
  tab: 'section.tab',
  grid: 'section.grid',
}

function lyricLines(line: Extract<LayoutLine, { kind: 'lyrics' }>): string[] {
  let chords = ''
  let lyric = ''
  let hasChord = false
  for (const item of line.items) {
    if (item.kind === 'gap') {
      lyric += item.text
      continue
    }
    for (const segment of item.segments) {
      if (segment.mark !== null) {
        hasChord = true
        // One space at least between chords: pad the lyric at this anchor if needed.
        const needed = chords === '' ? 0 : widthOf(chords) + 1
        const column = widthOf(lyric)
        if (column < needed) lyric += ' '.repeat(needed - column)
        chords += ' '.repeat(widthOf(lyric) - widthOf(chords)) + segment.mark.text
      }
      lyric += segment.text
    }
  }
  return hasChord ? [chords, lyric.trimEnd()] : [lyric.trimEnd()]
}

function lineText(line: LayoutLine): string[] {
  switch (line.kind) {
    case 'lyrics':
      return lyricLines(line)
    case 'comment':
    case 'literal':
    case 'unreadable':
      return [line.text]
    case 'chorusRecall':
      return [line.label ?? t('chart.chorusRecall')]
    case 'vocalCue':
      return [line.label ?? t('section.harmony'), ...line.lines.flatMap(lineText)]
    case 'spacer':
      return ['']
  }
}

export function plainText(source: string, songTitle: string): string {
  const layout = layoutChart(parseChart(source), {})
  const meta = layout.metadata
  const out: string[] = [meta.title[0] ?? songTitle]
  const artists = [...meta.artist, ...meta.composer]
  if (artists.length > 0) out.push(artists.join(', '))
  const key = readHeader(source).key
  if (key !== null) out.push(format('export.key', { key }))
  if (meta.tempo !== null) out.push(format('export.tempo', { tempo: meta.tempo }))
  if (meta.time !== null) out.push(format('export.time', { time: meta.time }))
  out.push('')
  for (const block of layout.blocks) {
    const nameKey = block.kind === null ? undefined : SECTION_NAMES[block.kind]
    const heading = block.label ?? (nameKey === undefined ? null : t(nameKey))
    if (block.kind !== null && heading !== null) out.push(heading)
    for (const line of block.lines) out.push(...lineText(line))
    if (block.kind !== null) out.push('')
  }
  return `${out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`
}
