export interface CommentHeadingLineLike {
  readonly kind: string
  readonly style?: string
  readonly text?: string
}

export const SECTION_COMMENT_RE =
  /^(?:intro(?:ducci[oó]n)?|verse|estrofa|verso|pre[\s-]?(?:chorus|coro)|post[\s-]?(?:chorus|coro)|chorus|coro|refrain|estribillo|refr[aá]n|bridge|puente|instrumental|interlude|interludio|solo|turnaround|breakdown|reprise|tag|vamp|coda|outro|ending|final)(?:\s+(?:\d+[a-z]?|[a-z]|\(\d+x\)|\d+x))?\s*:?$/i

/** Recognises common EN/ES `{comment: Verse 1}` / `{comment: Intro}` section headings. */
export function parseCommentSectionHeading(line: CommentHeadingLineLike): string | null {
  if (line.kind !== 'comment') return null
  if (line.style !== 'plain' && line.style !== 'box') return null
  if (typeof line.text !== 'string') return null
  const trimmed = line.text.trim()
  if (trimmed.length === 0 || !SECTION_COMMENT_RE.test(trimmed)) return null
  return trimmed.replace(/:\s*$/, '')
}
