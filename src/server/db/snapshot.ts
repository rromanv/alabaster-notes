import {
  SNAPSHOT_PAGE_BYTES,
  SNAPSHOT_PAGE_ITEMS,
  type SnapshotItem,
  type SnapshotPage,
  type SnapshotTotals,
} from '../../shared/api/snapshot'
import { ENTITY_TYPES, EntityTypeSchema } from '../../shared/entities'
import { ApiError } from '../http/errors'
import { d1, type Db } from './client'

/**
 * One snapshot page (A3 PLAN.md §3.3), read in one D1 batch so every read in it agrees.
 *
 * The page is chosen in SQL from at most 101 candidate IDs and a running total of their bodies'
 * UTF-8 bytes, so only the bodies being returned cross the D1 binding. Bodies are returned as the
 * stored JSON text and never parsed here.
 */
const CANDIDATES = SNAPSHOT_PAGE_ITEMS + 1

interface PageRow {
  readonly type: string
  readonly id: string
  readonly revision: number
  readonly updatedAt: number
  readonly data: string
}

/** At most 101 candidate IDs (and their bodies, inside D1 only) after `after`. */
const CANDIDATE_SQL = `
  SELECT entity_id, data FROM entities
  WHERE library_id = ?1 AND deleted_at IS NULL AND entity_id > ?2
  ORDER BY entity_id
  LIMIT ${CANDIDATES}`

const PAGE_SQL = `
  WITH ranked AS (
    SELECT
      entity_id,
      row_number() OVER (ORDER BY entity_id) AS rn,
      sum(length(CAST(data AS BLOB))) OVER (ORDER BY entity_id ROWS UNBOUNDED PRECEDING) AS running
    FROM (${CANDIDATE_SQL})
  )
  SELECT e.entity_type AS type, e.entity_id AS id, e.revision AS revision,
         e.updated_at AS updatedAt, e.data AS data
  FROM ranked r
  JOIN entities e ON e.library_id = ?1 AND e.entity_id = r.entity_id
  WHERE r.rn <= ${SNAPSHOT_PAGE_ITEMS} AND (r.rn = 1 OR r.running <= ${SNAPSHOT_PAGE_BYTES})
  ORDER BY e.entity_id`

export const HEAD_SQL = `
  SELECT max(
    coalesce((SELECT max(seq) FROM sync_changes WHERE library_id = ?1), 0),
    coalesce((SELECT head_seq FROM library_sync_state WHERE library_id = ?1), 0)
  ) AS head`

const COUNT_SQL = `SELECT count(*) AS n FROM (${CANDIDATE_SQL})`

const TOTALS_SQL = `
  SELECT entity_type AS type, count(*) AS n FROM entities
  WHERE library_id = ?1 AND deleted_at IS NULL
  GROUP BY entity_type`

/** Runs the statements as one D1 batch: a single implicit transaction, so the reads agree. */
async function batch(db: Db, statements: readonly [string, ...unknown[]][]) {
  const d1Db = db.$client
  return d1(() =>
    d1Db.batch(statements.map(([query, ...params]) => d1Db.prepare(query).bind(...params))),
  )
}

function rowsOf<T>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[]
}

function toItem(row: PageRow): SnapshotItem {
  return {
    type: EntityTypeSchema.parse(row.type),
    id: row.id,
    revision: row.revision,
    updatedAt: row.updatedAt,
    data: row.data,
  }
}

function toTotals(rows: readonly { type: string; n: number }[]): SnapshotTotals {
  const totals = Object.fromEntries(ENTITY_TYPES.map((type) => [type, 0])) as SnapshotTotals
  for (const row of rows) totals[EntityTypeSchema.parse(row.type)] = row.n
  return totals
}

function pageOf(
  libraryId: string,
  cursor: number,
  totals: SnapshotTotals | null,
  rows: readonly PageRow[],
  candidateCount: number,
): SnapshotPage {
  const items = rows.map(toItem)
  const last = items.at(-1)
  return {
    libraryId,
    cursor: String(cursor),
    totals,
    items,
    next: last !== undefined && candidateCount > items.length ? last.id : null,
  }
}

export async function readFirstPage(db: Db, libraryId: string): Promise<SnapshotPage> {
  const [head, totals, count, rows] = await batch(db, [
    [HEAD_SQL, libraryId],
    [TOTALS_SQL, libraryId],
    [COUNT_SQL, libraryId, ''],
    [PAGE_SQL, libraryId, ''],
  ])
  return pageOf(
    libraryId,
    rowsOf<{ head: number }>(head)[0]?.head ?? 0,
    toTotals(rowsOf<{ type: string; n: number }>(totals)),
    rowsOf<PageRow>(rows),
    rowsOf<{ n: number }>(count)[0]?.n ?? 0,
  )
}

/**
 * A later page. The library's change-log head must still equal the snapshot's cursor: a forged
 * cursor beyond the head is `400`, and a head that moved is `410 SNAPSHOT_EXPIRED`.
 */
export async function readLaterPage(
  db: Db,
  libraryId: string,
  cursor: number,
  after: string,
): Promise<SnapshotPage> {
  const [head, count, rows] = await batch(db, [
    [HEAD_SQL, libraryId],
    [COUNT_SQL, libraryId, after],
    [PAGE_SQL, libraryId, after],
  ])
  const current = rowsOf<{ head: number }>(head)[0]?.head ?? 0
  if (cursor > current) throw new ApiError('VALIDATION_FAILED')
  if (cursor !== current) throw new ApiError('SNAPSHOT_EXPIRED')
  return pageOf(
    libraryId,
    cursor,
    null,
    rowsOf<PageRow>(rows),
    rowsOf<{ n: number }>(count)[0]?.n ?? 0,
  )
}
