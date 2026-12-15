import { utf8Bytes } from '@/bootstrap/snapshot'

import { fitsLimits, isEmptyChart, MAX_FILE_BYTES } from './read-files'
import { splitMultiSong } from './split'

type Problem = 'empty' | 'pasteLimit' | 'tooLarge' | 'tooMany' | 'readFailed' | 'unreadable'

export interface ReviewSegment {
  readonly position: string | null
  text: string
  problem: Problem | null
}

/** Only unqueued text lives here. Positions identify occurrences, not unique strings. */
export interface SegmentReview {
  readonly remaining: ReviewSegment[]
  readonly added: number | null
  current: number
}

export function startReview(text = ''): SegmentReview {
  return { remaining: [{ position: null, text, problem: null }], current: 0, added: null }
}

export function editSegment(review: SegmentReview, text: string): void {
  const segment = review.remaining[review.current]
  if (segment === undefined || segment.text === text) return
  segment.text = text
  segment.problem = null
}

export function discardSegment(review: SegmentReview): void {
  review.remaining.splice(review.current, 1)
  review.current = Math.min(review.current, Math.max(0, review.remaining.length - 1))
}

export function unreadableAt(text: string): number {
  // Unicode mode matches lone surrogates but skips well-formed pairs.
  const invalid = text.search(/[\ud800-\udfff]/u)
  const nul = text.indexOf('\0')
  if (invalid < 0) return nul
  return nul < 0 ? invalid : Math.min(nul, invalid)
}

function validate(text: string): Problem | null {
  if (isEmptyChart(text)) return 'empty'
  if (unreadableAt(text) >= 0) return 'unreadable'
  return fitsLimits(text) ? null : 'tooLarge'
}

export interface ReviewEntry {
  readonly name: string | null
  readonly text: string
}

export async function queueSegments(
  review: SegmentReview,
  source: { kind: 'scan' | 'paste'; name: string },
  enqueue: (entries: readonly ReviewEntry[], split: boolean) => Promise<number>,
): Promise<SegmentReview & { added: number; split: boolean }> {
  const parts: ReviewSegment[] = []
  const entries: ReviewEntry[] = []
  let split = false
  for (const part of review.remaining) {
    if (source.kind === 'paste' && utf8Bytes(part.text) > MAX_FILE_BYTES) {
      parts.push({ ...part, problem: 'pasteLimit' })
      continue
    }
    const batch = splitMultiSong(part.text)
    split ||= batch.split || part.position !== null
    if (batch.segments.length === 0) {
      parts.push({ ...part, problem: 'empty' })
      continue
    }
    for (const [index, text] of batch.segments.entries()) {
      // A correction may itself be split. Keep its parent's number, even on later retries.
      const position =
        batch.segments.length === 1
          ? part.position
          : `${part.position === null ? '' : `${part.position}.`}${index + 1}`
      const problem = validate(text)
      parts.push({ position, text, problem })
      if (problem !== null) continue
      const name =
        position !== null
          ? `${source.name} (#${position})`
          : source.kind === 'scan'
            ? source.name
            : null
      entries.push({ name, text })
    }
  }

  // addTexts admits a prefix of *valid* entries. Invalid parts never consume a slot.
  const added = entries.length === 0 ? 0 : await enqueue(entries, split)
  let validIndex = 0
  const remaining = parts.filter((part) => {
    if (part.problem !== null) return true
    if (validIndex++ < added) return false
    part.problem = added < 0 ? 'readFailed' : 'tooMany'
    return true
  })
  return { remaining, current: 0, added: Math.max(0, added), split }
}
