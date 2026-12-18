import type { SnapshotPage, SnapshotTotals } from '../../shared/api/snapshot'
import { ENTITY_BODY_SCHEMAS, ENTITY_TYPES } from '../../shared/entities'
import type { ApiFailure, ApiOutcome } from '@/api/http'
import { portableBody } from '@/db/library/ownership'

import type { ValidatedItem } from './project'

/**
 * Downloads and validates every snapshot page in memory (A3 PLAN.md §4.4). Nothing is written
 * here: a validation failure discards everything, and the caller commits only a complete,
 * consistent result.
 */
export type GetPage = (next?: {
  readonly cursor: string
  readonly after: string
}) => Promise<ApiOutcome<SnapshotPage>>

export type DownloadResult =
  | {
      readonly kind: 'complete'
      readonly cursor: string
      readonly totals: SnapshotTotals
      readonly items: readonly ValidatedItem[]
    }
  /** The data broke a snapshot rule: never retried automatically. */
  | { readonly kind: 'invalid'; readonly reason: string; readonly ownershipBlocked?: true }
  /** The library kept changing: retryable. */
  | { readonly kind: 'restarts-exhausted' }
  | { readonly kind: 'stopped'; readonly failure: ApiFailure }

/** Restarts after `410 SNAPSHOT_EXPIRED`, per run. */
export const MAX_RESTARTS = 3
/** The most body text one snapshot may hold in memory. */
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024

/** UTF-8 bytes of a string, without encoding it: 1–3 per code unit, 4 per surrogate pair. */
export function utf8Bytes(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit < 0x80) bytes += 1
    else if (unit < 0x800) bytes += 2
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

export interface DownloadOptions {
  readonly libraryId: string
  /** Tests lower this; the app uses MAX_SNAPSHOT_BYTES. */
  readonly maxBytes?: number
  readonly getPage: GetPage
  /** Optional per-page gate (e.g. cross-tab `PERFORMING_LOCK` probe, C3 AM11); false aborts cleanly. */
  readonly beforePage?: () => Promise<boolean>
  readonly onProgress?: (received: number, total: number) => void
}

class SnapshotInvalid extends Error {
  override readonly name = 'SnapshotInvalid'
}

class SnapshotOwnershipError extends SnapshotInvalid {}

function fail(reason: string): never {
  throw new SnapshotInvalid(reason)
}

function sum(totals: SnapshotTotals): number {
  return ENTITY_TYPES.reduce((total, type) => total + totals[type], 0)
}

function validateItem(item: SnapshotPage['items'][number]): ValidatedItem {
  let body: unknown
  try {
    body = JSON.parse(item.data) as unknown
  } catch {
    fail('data is not JSON')
  }
  if (!portableBody(body)) throw new SnapshotOwnershipError('Unverified snapshot ownership')
  const parsed = ENTITY_BODY_SCHEMAS[item.type].safeParse(body)
  if (!parsed.success) fail('item body is invalid')
  return {
    type: item.type,
    id: item.id,
    revision: item.revision,
    updatedAt: item.updatedAt,
    body: parsed.data,
  } as ValidatedItem
}

type Attempt = DownloadResult | { readonly kind: 'expired' }

async function attempt(options: DownloadOptions): Promise<Attempt> {
  const items: ValidatedItem[] = []
  let cursor: string | null = null
  let totals: SnapshotTotals | null = null
  let after: string | null = null
  let lastId = ''
  let bytes = 0

  for (let pages = 0; ; pages++) {
    if (options.beforePage !== undefined && !(await options.beforePage())) {
      return { kind: 'stopped', failure: { kind: 'aborted' } }
    }
    const outcome = await options.getPage(
      cursor === null || after === null ? undefined : { cursor, after },
    )
    if (outcome.kind === 'expired') return { kind: 'expired' }
    if (outcome.kind !== 'ok') return { kind: 'stopped', failure: outcome }
    const page = outcome.data

    if (page.libraryId !== options.libraryId) fail('page for another library')
    if (cursor === null) {
      if (page.totals === null) fail('first page has no totals')
      cursor = page.cursor
      totals = page.totals
    } else if (page.cursor !== cursor) {
      fail('cursor changed between pages')
    }
    if (totals === null) fail('no totals')
    // `pages` counts from 0: at most one page per item, plus one (an empty last page).
    if (pages + 1 > sum(totals) + 1) fail('more pages than the snapshot can hold')

    for (const item of page.items) {
      // Strictly ascending across the whole snapshot: no duplicates, no going back.
      if (item.id <= lastId) fail('item out of order or repeated')
      lastId = item.id
      bytes += utf8Bytes(item.data)
      if (bytes > (options.maxBytes ?? MAX_SNAPSHOT_BYTES))
        fail('snapshot too large for this device')
      items.push(validateItem(item))
    }
    options.onProgress?.(items.length, sum(totals))

    const last = page.items.at(-1)
    if (page.next === null) break
    if (last === undefined) fail('an empty page that is not the last')
    if (page.next !== last.id) fail('next does not match the last item')
    after = page.next
  }

  for (const type of ENTITY_TYPES) {
    const received = items.filter((item) => item.type === type).length
    if (received !== totals[type]) fail(`${type}: received ${received}, expected ${totals[type]}`)
  }
  return { kind: 'complete', cursor, totals, items }
}

export async function downloadSnapshot(options: DownloadOptions): Promise<DownloadResult> {
  try {
    for (let restart = 0; restart <= MAX_RESTARTS; restart++) {
      const result = await attempt(options)
      if (result.kind !== 'expired') return result
    }
    return { kind: 'restarts-exhausted' }
  } catch (error: unknown) {
    if (error instanceof SnapshotOwnershipError)
      return { kind: 'invalid', reason: error.message, ownershipBlocked: true }
    if (error instanceof SnapshotInvalid) return { kind: 'invalid', reason: error.message }
    throw error
  }
}
