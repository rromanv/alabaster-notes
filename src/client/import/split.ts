import { scanSource, type Scan } from '@/music/light'

type ScannedLine = Scan['lines'][number]

export interface MultiSongSplit {
  readonly split: boolean
  readonly segments: readonly string[]
}

const NEW_SONG_DIRECTIVE_RE = /^\s*(?:new_song|ns)\s*:?\s*$/i

function isSplitLine(scanned: ScannedLine): boolean {
  if (scanned.literal || scanned.tokens === null) return false
  let directiveInner: string | null = null
  for (const token of scanned.tokens) {
    if (token.kind === 'text') {
      if (token.text.trim() !== '') return false
      continue
    }
    if (token.kind === 'directive') {
      if (directiveInner !== null) return false
      directiveInner = token.inner
      continue
    }
    return false
  }
  return directiveInner !== null && NEW_SONG_DIRECTIVE_RE.test(directiveInner)
}

function trimEdgeBlankLines(lines: readonly ScannedLine[]): readonly ScannedLine[] {
  let start = 0
  let end = lines.length
  while (start < end) {
    const line = lines[start]
    if (line === undefined) break
    const stripped = line.line.text.slice(line.bomOffset)
    if (stripped.trim() !== '') break
    start += 1
  }
  while (end > start) {
    const line = lines[end - 1]
    if (line === undefined) break
    const stripped = line.line.text.slice(line.bomOffset)
    if (stripped.trim() !== '') break
    end -= 1
  }
  return lines.slice(start, end)
}

function joinLines(lines: readonly ScannedLine[]): string {
  if (lines.length === 0) return ''
  let out = ''
  for (let i = 0; i < lines.length; i += 1) {
    const current = lines[i]
    if (current === undefined) continue
    const text = i === 0 ? current.line.text.slice(current.bomOffset) : current.line.text
    out += i < lines.length - 1 ? text + current.line.terminator : text
  }
  return out
}

/** Splits ChordPro `{new_song}` / `{ns}` songbooks outside comments and literal blocks. */
export function splitMultiSong(text: string): MultiSongSplit {
  if (!text.includes('{')) return { split: false, segments: [text] }
  const scan = scanSource(text)
  const splitIndices: number[] = []
  for (let i = 0; i < scan.lines.length; i += 1) {
    const line = scan.lines[i]
    if (line !== undefined && isSplitLine(line)) splitIndices.push(i)
  }
  if (splitIndices.length === 0) return { split: false, segments: [text] }

  const segments: string[] = []
  let start = 0
  for (const splitAt of [...splitIndices, scan.lines.length]) {
    const slice = trimEdgeBlankLines(scan.lines.slice(start, splitAt))
    if (slice.length > 0) {
      const joined = joinLines(slice)
      if (joined.trim() !== '') segments.push(joined)
    }
    start = splitAt + 1
  }

  return { split: true, segments }
}
