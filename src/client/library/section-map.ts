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

export interface BlockHeader {
  readonly kind: string | null
  readonly label: string | null
}

export function sectionHeading(block: BlockHeader): string | null {
  if (block.label !== null) return block.label
  if (block.kind === null || !Object.hasOwn(SECTION_HEADINGS, block.kind)) return null
  const key = SECTION_HEADINGS[block.kind]
  return key === undefined ? null : t(key)
}

const PRE_CHORUS_RE = /^(?:pre[\s-]?(?:chorus|coro))\b/i
const CHORUS_RE = /^(?:chorus|coro|refrain|estribillo)\b/i
const BRIDGE_RE = /^(?:bridge|puente)\b/i
const VERSE_RE = /^(?:verse|estrofa|verso)\b/i
const INTRO_RE = /^(?:intro|introducci[oó]n)\b/i
const OUTRO_RE = /^(?:outro|ending|final|coda)\b/i
const INSTRUMENTAL_RE = /^(?:instrumental|interlude|interludio|solo|turnaround)\b/i
const TRAILING_NUM_RE = /\b(\d+)\s*$/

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
  const raw: RawMapEntry[] = []

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex]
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
