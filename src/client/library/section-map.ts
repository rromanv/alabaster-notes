import { t, type CopyKey } from '@/copy/en'

export const SECTION_HEADINGS: Readonly<Record<string, CopyKey>> = {
  verse: 'section.verse',
  chorus: 'section.chorus',
  bridge: 'section.bridge',
  tab: 'section.tab',
  grid: 'section.grid',
  intro: 'section.intro',
  instrumental: 'section.instrumental',
  outro: 'section.outro',
}

export type SectionTone = 'chorus' | 'bridge' | 'verse' | 'muted'

export interface SongMapEntry {
  readonly blockIndex: number
  readonly label: string
  readonly shortCode: string
  readonly ariaLabel: string
  readonly tone: SectionTone
}

export interface DisplayLineLike {
  readonly kind: string
  readonly style?: string
  readonly text?: string
}

export interface BlockHeader<TLine extends DisplayLineLike = DisplayLineLike> {
  readonly kind: string | null
  readonly label: string | null
  readonly lines?: readonly TLine[]
}

export interface DisplaySection<TLine extends DisplayLineLike = DisplayLineLike> {
  readonly kind: string | null
  readonly label: string | null
  readonly lines: readonly TLine[]
}

export function sectionHeading(block: BlockHeader): string | null {
  if (block.label !== null) return block.label
  if (block.kind === null || !Object.hasOwn(SECTION_HEADINGS, block.kind)) return null
  const key = SECTION_HEADINGS[block.kind]
  return key === undefined ? null : t(key)
}

const PRE_CHORUS_RE = /^(?:pre[\s-]?(?:chorus|coro))\b/i
const CHORUS_RE = /^(?:chorus|coro|refrain|estribillo|refr[aá]n)\b/i
const BRIDGE_RE = /^(?:bridge|puente)\b/i
const VERSE_RE = /^(?:verse|estrofa|verso)\b/i
const INTRO_RE = /^(?:intro|introducci[oó]n)\b/i
const OUTRO_RE = /^(?:outro|ending|final|coda)\b/i
const INSTRUMENTAL_RE = /^(?:instrumental|interlude|interludio|solo|turnaround)\b/i
const TRAILING_NUM_RE = /\b(\d+)\s*$/
const SECTION_COMMENT_RE =
  /^(?:intro(?:ducci[oó]n)?|verse|estrofa|verso|pre[\s-]?(?:chorus|coro)|post[\s-]?(?:chorus|coro)|chorus|coro|refrain|estribillo|refr[aá]n|bridge|puente|instrumental|interlude|interludio|solo|turnaround|breakdown|reprise|tag|vamp|coda|outro|ending|final)(?:\s+(?:\d+[a-z]?|[a-z]|\(\d+x\)|\d+x))?\s*:?$/i

export function inferCommentSectionKind(label: string): string {
  const trimmed = label.trim()
  if (PRE_CHORUS_RE.test(trimmed)) return 'prechorus'
  if (INTRO_RE.test(trimmed)) return 'intro'
  if (VERSE_RE.test(trimmed)) return 'verse'
  if (CHORUS_RE.test(trimmed)) return 'chorus'
  if (BRIDGE_RE.test(trimmed)) return 'bridge'
  if (INSTRUMENTAL_RE.test(trimmed)) return 'instrumental'
  if (OUTRO_RE.test(trimmed)) return 'outro'
  return 'part'
}

export function parseCommentSectionHeading(line: DisplayLineLike): string | null {
  if (line.kind !== 'comment') return null
  if (line.style !== 'plain' && line.style !== 'box') return null
  if (typeof line.text !== 'string') return null
  const trimmed = line.text.trim()
  if (trimmed.length === 0 || !SECTION_COMMENT_RE.test(trimmed)) return null
  return trimmed.replace(/:\s*$/, '')
}

function trimSpacers<TLine extends DisplayLineLike>(lines: readonly TLine[]): TLine[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start]?.kind === 'spacer') start += 1
  while (end > start && lines[end - 1]?.kind === 'spacer') end -= 1
  return lines.slice(start, end)
}

/**
 * Presentation-only projection that promotes common EN/ES `{comment: Verse 1}` / `{comment: Intro}`
 * headings inside headerless blocks into unified display section cards without mutating canonical
 * ChordPro source. Standalone comment cues with no following lines remain borderless.
 */
export function expandDisplaySections<TLine extends DisplayLineLike>(
  blocks: readonly DisplaySection<TLine>[],
): DisplaySection<TLine>[] {
  const expanded: DisplaySection<TLine>[] = []

  for (const block of blocks) {
    if (block.kind !== null || block.label !== null) {
      expanded.push(block)
      continue
    }

    const headings: Array<{ readonly index: number; readonly label: string }> = []
    for (let i = 0; i < block.lines.length; i += 1) {
      const line = block.lines[i]
      if (line === undefined) continue
      const label = parseCommentSectionHeading(line)
      if (label !== null) headings.push({ index: i, label })
    }

    if (headings.length === 0) {
      expanded.push(block)
      continue
    }

    let cursor = 0
    const pendingLoose: TLine[] = []
    const flushLoose = (): void => {
      const trimmed = trimSpacers(pendingLoose)
      pendingLoose.length = 0
      if (trimmed.length > 0) {
        expanded.push({ kind: null, label: null, lines: trimmed })
      }
    }

    for (let h = 0; h < headings.length; h += 1) {
      const current = headings[h]
      if (current === undefined) continue
      const nextIndex = headings[h + 1]?.index ?? block.lines.length

      if (current.index > cursor) {
        pendingLoose.push(...block.lines.slice(cursor, current.index))
      }

      const body = trimSpacers(block.lines.slice(current.index + 1, nextIndex))
      if (body.some((line) => line.kind !== 'spacer')) {
        flushLoose()
        expanded.push({ kind: null, label: current.label, lines: body })
      } else {
        pendingLoose.push(...block.lines.slice(current.index, nextIndex))
      }
      cursor = nextIndex
    }

    if (cursor < block.lines.length) {
      pendingLoose.push(...block.lines.slice(cursor))
    }
    flushLoose()
  }

  return expanded
}

export function sectionTone(block: BlockHeader): SectionTone {
  if (block.label !== null && PRE_CHORUS_RE.test(block.label.trim())) return 'chorus'
  if (block.kind === 'chorus') return 'chorus'
  if (block.kind === 'bridge') return 'bridge'
  if (block.kind === 'verse') return 'verse'
  if (
    block.kind === 'intro' ||
    block.kind === 'outro' ||
    block.kind === 'instrumental' ||
    block.kind === 'tab' ||
    block.kind === 'grid'
  ) {
    return 'muted'
  }
  if (block.label === null) return 'muted'
  const trimmed = block.label.trim()
  if (CHORUS_RE.test(trimmed)) return 'chorus'
  if (BRIDGE_RE.test(trimmed)) return 'bridge'
  if (VERSE_RE.test(trimmed)) return 'verse'
  return 'muted'
}

interface RawMapEntry {
  readonly blockIndex: number
  readonly label: string
  readonly baseCode: string
  readonly explicitNumber: string | null
  readonly tone: SectionTone
}

function classifyBaseCode(block: BlockHeader, label: string): string {
  const trimmed = label.trim()
  if (PRE_CHORUS_RE.test(trimmed)) return 'PC'
  if (block.kind === 'intro' || INTRO_RE.test(trimmed)) return 'I'
  if (block.kind === 'verse' || VERSE_RE.test(trimmed)) return 'V'
  if (block.kind === 'chorus' || CHORUS_RE.test(trimmed)) return 'C'
  if (block.kind === 'bridge' || BRIDGE_RE.test(trimmed)) return 'B'
  if (block.kind === 'instrumental' || INSTRUMENTAL_RE.test(trimmed)) return 'Inst'
  if (block.kind === 'outro' || OUTRO_RE.test(trimmed)) return 'O'
  if (block.kind === 'tab') return 'Tab'
  if (block.kind === 'grid') return 'Grid'
  const firstWord = trimmed.split(/\s+/)[0] ?? trimmed
  const chars = Array.from(firstWord)
  return chars.slice(0, 5).join('')
}

/**
 * Produces compact EN/ES Song Map chips directly aligned to rendered `ChartView` section blocks.
 * Blocks where `sectionHeading(block) === null` are omitted so chip indexes stay 1:1 with cards.
 */
export function buildSongMap(blocks: readonly BlockHeader[]): SongMapEntry[] {
  const source: readonly BlockHeader[] = blocks.every(
    (block): block is DisplaySection => block.lines !== undefined,
  )
    ? expandDisplaySections(blocks)
    : blocks

  const raw: RawMapEntry[] = []

  for (let blockIndex = 0; blockIndex < source.length; blockIndex += 1) {
    const block = source[blockIndex]
    if (block === undefined) continue
    const label = sectionHeading(block)
    if (label === null) continue
    const trimmed = label.trim()
    if (trimmed.length === 0) continue
    const numMatch = TRAILING_NUM_RE.exec(trimmed)
    raw.push({
      blockIndex,
      label: trimmed,
      baseCode: classifyBaseCode(block, trimmed),
      explicitNumber: numMatch?.[1] ?? null,
      tone: sectionTone(block),
    })
  }

  const unnumberedVerseCount = raw.filter(
    (entry) => entry.baseCode === 'V' && entry.explicitNumber === null,
  ).length

  let unnumberedVerseIndex = 0
  const labelOccurrences = new Map<string, number>()

  return raw.map((entry) => {
    let shortCode: string
    if (entry.explicitNumber !== null && ['V', 'C', 'B', 'PC', 'I', 'O'].includes(entry.baseCode)) {
      shortCode = `${entry.baseCode}${entry.explicitNumber}`
    } else if (entry.baseCode === 'V' && unnumberedVerseCount > 1) {
      unnumberedVerseIndex += 1
      shortCode = `V${unnumberedVerseIndex}`
    } else {
      shortCode = entry.baseCode
    }

    const pairKey = `${shortCode}\u0000${entry.label}`
    const seen = (labelOccurrences.get(pairKey) ?? 0) + 1
    labelOccurrences.set(pairKey, seen)

    const ariaLabel =
      seen === 1 ? `${shortCode}, ${entry.label}` : `${shortCode}, ${entry.label} (${seen})`

    return {
      blockIndex: entry.blockIndex,
      label: entry.label,
      shortCode,
      ariaLabel,
      tone: entry.tone,
    }
  })
}
