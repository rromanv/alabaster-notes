import { utf8Bytes } from '@/bootstrap/snapshot'

import { ENTITY_BODY_SCHEMAS, MAX_BODY_BYTES } from '../../../shared/entities'
import { fitUtf16, LIMITS } from '../../../shared/limits'

export const DEFAULT_DRAFT_SUFFIX = '(backup draft)'
export function arrangementCopyName(name: string, suffix: string) {
  return `${fitUtf16(name, LIMITS.arrangementName - suffix.length - 1)} ${suffix}`
}
const DRAFT_BUDGET_UUID = '00000000-0000-4000-8000-000000000000'

/**
 * Shared arrangement name-fitting helper used across backup export/parse/restore and sync
 * conflict keep-both copies so every generated arrangement body fits `MAX_BODY_BYTES`.
 */
export function fitArrangementNameForBody(
  songId: string,
  preferred: string,
  fallback: string,
  source: string,
  createdAt?: number,
): string | null {
  const fits = (name: string): boolean => {
    const body = { songId, name, source, ...(createdAt === undefined ? {} : { createdAt }) }
    return (
      ENTITY_BODY_SCHEMAS.arrangement.safeParse(body).success &&
      utf8Bytes(JSON.stringify(body)) <= MAX_BODY_BYTES
    )
  }
  const cand = fitUtf16(preferred, LIMITS.arrangementName)
  if (cand.length > 0 && fits(cand)) return cand
  const base = fitUtf16(fallback, LIMITS.arrangementName)
  if (base.length > 0 && fits(base)) return base
  const minimal = base.slice(0, 1) || '1'
  return fits(minimal) ? minimal : null
}

/** Validates that a draft fits as a serialized `arrangement` body using the exact naming budget. */
export function draftFitsArrangementBody(
  source: string,
  songTitle: string,
  draftSuffix: string = DEFAULT_DRAFT_SUFFIX,
): boolean {
  if (source.length > LIMITS.chartSource || utf8Bytes(source) > MAX_BODY_BYTES) {
    return false
  }
  return (
    fitArrangementNameForBody(
      DRAFT_BUDGET_UUID,
      `${songTitle} ${draftSuffix}`,
      draftSuffix,
      source,
    ) !== null
  )
}
