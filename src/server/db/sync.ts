import {
  CHANGES_PAGE_BYTES,
  CHANGES_PAGE_ITEMS,
  type ChangeItem,
  type ChangesResponse,
  type PushOperation,
  type PushReceipt,
  type PushRequest,
  type PushResponse,
} from '../../shared/api/sync'
import {
  ENTITY_BODY_SCHEMAS,
  EntityTypeSchema,
  MAX_BODY_BYTES,
  type EntityType,
} from '../../shared/entities'
import { ApiError } from '../http/errors'
import { d1, type Db } from './client'
import { HEAD_SQL } from './snapshot'

/**
 * Transactional incremental sync against Cloudflare D1 (C3 PLAN.md §2.3, AM1, AM8, AM10, AM13, AM14).
 * Every operation in `pushSyncOperations` executes in ONE implicit SQLite transaction (`d1Db.batch`)
 * with optimistic revision preconditions, parent/child guards, and durable idempotent receipts.
 */
const CANDIDATES = CHANGES_PAGE_ITEMS + 1

const MIN_CURSOR_SQL =
  'SELECT coalesce(min_cursor, 0) AS minCursor FROM library_sync_state WHERE library_id = ?1'

const CHANGE_CANDIDATE_SQL = `
  SELECT entity_id, changed_seq, data FROM entities
  WHERE library_id = ?1 AND changed_seq > ?2
  ORDER BY changed_seq ASC
  LIMIT ${CANDIDATES}`

const CHANGE_COUNT_SQL = `SELECT count(*) AS n FROM (${CHANGE_CANDIDATE_SQL})`

const CHANGE_PAGE_SQL = `
  WITH ranked AS (
    SELECT
      entity_id,
      changed_seq,
      row_number() OVER (ORDER BY changed_seq ASC) AS rn,
      sum(length(CAST(data AS BLOB))) OVER (ORDER BY changed_seq ASC ROWS UNBOUNDED PRECEDING) AS running
    FROM (${CHANGE_CANDIDATE_SQL})
  )
  SELECT e.entity_type AS type, e.entity_id AS id, e.revision AS revision,
         e.changed_seq AS seq, e.updated_at AS updatedAt, e.deleted_at AS deletedAt,
         e.data AS data, sc.op_id AS lastOpId
  FROM ranked r
  JOIN entities e ON e.library_id = ?1 AND e.entity_id = r.entity_id
  LEFT JOIN sync_changes sc ON sc.seq = e.changed_seq AND sc.library_id = ?1
  WHERE r.rn <= ${CHANGES_PAGE_ITEMS} AND (r.rn = 1 OR r.running <= ${CHANGES_PAGE_BYTES})
  ORDER BY e.changed_seq ASC`

const encoder = new TextEncoder()

function utf8Bytes(text: string): number {
  return encoder.encode(text).byteLength
}

interface AppliedRow {
  readonly entityType: string
  readonly entityId: string
  readonly revision: number
  readonly seq: number
  readonly deletedAt: number | null
}

interface EntityRow {
  readonly entityType: string
  readonly revision: number
  readonly data: string
  readonly updatedAt: number
  readonly deletedAt: number | null
}

interface ParentRow {
  readonly id: string
  readonly type: string
  readonly revision: number
  readonly updatedAt: number
  readonly deletedAt: number | null
}

interface ChangeRow {
  readonly type: string
  readonly id: string
  readonly revision: number
  readonly seq: number
  readonly updatedAt: number
  readonly deletedAt: number | null
  readonly data: string
  readonly lastOpId: string | null
}

interface ParentRef {
  readonly id: string
  readonly type: 'song' | 'setlist' | 'tag'
}

function rowsOf<T>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[]
}

async function rawBatch(
  db: Db,
  statements: readonly [string, ...unknown[]][],
): Promise<D1Result[]> {
  const d1Db = db.$client
  return d1Db.batch(statements.map(([sql, ...params]) => d1Db.prepare(sql).bind(...params)))
}

async function runBatch(
  db: Db,
  statements: readonly [string, ...unknown[]][],
): Promise<D1Result[]> {
  return d1(() => rawBatch(db, statements))
}

function isConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const causeText = error.cause instanceof Error ? error.cause.message : ''
  const text = `${error.message} ${causeText}`
  return /SQLITE_CONSTRAINT|UNIQUE constraint failed|CHECK constraint failed|FOREIGN KEY constraint failed/i.test(
    text,
  )
}

function parentRefsFor(type: EntityType, body: Record<string, unknown>): readonly ParentRef[] {
  switch (type) {
    case 'arrangement':
      return typeof body.songId === 'string' ? [{ id: body.songId, type: 'song' }] : []
    case 'setlistEntry':
      return typeof body.setlistId === 'string' ? [{ id: body.setlistId, type: 'setlist' }] : []
    case 'songTag': {
      const refs: ParentRef[] = []
      if (typeof body.songId === 'string') refs.push({ id: body.songId, type: 'song' })
      if (typeof body.tagId === 'string') refs.push({ id: body.tagId, type: 'tag' })
      return refs
    }
    case 'song':
    case 'setlist':
    case 'tag':
      return []
  }
}

function parentLiveClause(
  refs: readonly ParentRef[],
  startParamIndex: number,
): { readonly sql: string; readonly params: unknown[] } {
  if (refs.length === 0) return { sql: '', params: [] }
  const parts: string[] = []
  const params: unknown[] = []
  let idx = startParamIndex
  for (const ref of refs) {
    parts.push(
      `AND EXISTS (SELECT 1 FROM entities p WHERE p.library_id = ?1 AND p.entity_id = ?${idx} AND p.entity_type = ?${idx + 1} AND p.deleted_at IS NULL)`,
    )
    params.push(ref.id, ref.type)
    idx += 2
  }
  return { sql: parts.join(' '), params }
}

function parentReadStatement(
  libraryId: string,
  refs: readonly ParentRef[],
): [string, ...unknown[]] | null {
  if (refs.length === 0) return null
  if (refs.length === 1) {
    const ref = refs[0]
    if (ref === undefined) return null
    return [
      `SELECT entity_id AS id, entity_type AS type, revision, updated_at AS updatedAt, deleted_at AS deletedAt
       FROM entities WHERE library_id = ?1 AND entity_id = ?2 AND entity_type = ?3`,
      libraryId,
      ref.id,
      ref.type,
    ]
  }
  const [first, second] = refs
  if (first === undefined || second === undefined) return null
  return [
    `SELECT entity_id AS id, entity_type AS type, revision, updated_at AS updatedAt, deleted_at AS deletedAt
     FROM entities WHERE library_id = ?1
       AND ((entity_id = ?2 AND entity_type = ?3) OR (entity_id = ?4 AND entity_type = ?5))`,
    libraryId,
    first.id,
    first.type,
    second.id,
    second.type,
  ]
}

function noLiveChildrenClause(type: EntityType): {
  readonly sql: string
  readonly checkSql: string | null
} {
  switch (type) {
    case 'song':
      return {
        sql: `AND NOT EXISTS (SELECT 1 FROM entities c WHERE c.library_id = ?1 AND c.entity_type IN ('arrangement', 'songTag') AND c.deleted_at IS NULL AND json_extract(c.data, '$.songId') = ?3)`,
        checkSql: `SELECT 1 AS hasLive FROM entities c WHERE c.library_id = ?1 AND c.entity_type IN ('arrangement', 'songTag') AND c.deleted_at IS NULL AND json_extract(c.data, '$.songId') = ?2 LIMIT 1`,
      }
    case 'setlist':
      return {
        sql: `AND NOT EXISTS (SELECT 1 FROM entities c WHERE c.library_id = ?1 AND c.entity_type = 'setlistEntry' AND c.deleted_at IS NULL AND json_extract(c.data, '$.setlistId') = ?3)`,
        checkSql: `SELECT 1 AS hasLive FROM entities c WHERE c.library_id = ?1 AND c.entity_type = 'setlistEntry' AND c.deleted_at IS NULL AND json_extract(c.data, '$.setlistId') = ?2 LIMIT 1`,
      }
    case 'tag':
      return {
        sql: `AND NOT EXISTS (SELECT 1 FROM entities c WHERE c.library_id = ?1 AND c.entity_type = 'songTag' AND c.deleted_at IS NULL AND json_extract(c.data, '$.tagId') = ?3)`,
        checkSql: `SELECT 1 AS hasLive FROM entities c WHERE c.library_id = ?1 AND c.entity_type = 'songTag' AND c.deleted_at IS NULL AND json_extract(c.data, '$.tagId') = ?2 LIMIT 1`,
      }
    case 'arrangement':
    case 'setlistEntry':
    case 'songTag':
      return { sql: '', checkSql: null }
  }
}

function alreadyAppliedReceipt(op: PushOperation, row: AppliedRow): PushReceipt {
  if (row.entityType !== op.entityType || row.entityId !== op.entityId) {
    return {
      opId: op.opId,
      status: 'rejected',
      entityType: op.entityType,
      entityId: op.entityId,
      code: 'VALIDATION_FAILED',
    }
  }
  return {
    opId: op.opId,
    status: 'already-applied',
    entityType: op.entityType,
    entityId: op.entityId,
    revision: row.revision === 0 ? null : row.revision,
    seq: row.seq === 0 ? null : String(row.seq),
    deletedAt: row.deletedAt,
  }
}

function classifyParentFailure(
  op: PushOperation,
  refs: readonly ParentRef[],
  parentRows: readonly ParentRow[],
  existing: EntityRow | undefined,
  serialized: string,
): PushReceipt | null {
  if (refs.length === 0) return null
  const byKey = new Map(parentRows.map((p) => [`${p.type}:${p.id}`, p]))
  // Precedence (AM13/AM14): parent-deleted beats missing parent NOT_FOUND.
  for (const ref of refs) {
    const found = byKey.get(`${ref.type}:${ref.id}`)
    if (found !== undefined && found.deletedAt !== null) {
      return {
        opId: op.opId,
        status: 'conflict',
        entityType: op.entityType,
        entityId: op.entityId,
        conflictReason: 'parent-deleted',
        serverRevision: existing?.revision ?? null,
        serverUpdatedAt: existing?.updatedAt ?? found.updatedAt,
        serverDeletedAt: existing?.deletedAt ?? found.deletedAt,
        serverData: existing?.data ?? serialized,
      }
    }
  }
  for (const ref of refs) {
    if (!byKey.has(`${ref.type}:${ref.id}`)) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'NOT_FOUND',
      }
    }
  }
  return null
}

async function applyPutOperation(
  db: Db,
  libraryId: string,
  op: PushOperation,
  bodyRaw: unknown,
  now: number,
): Promise<PushReceipt> {
  const parsed = ENTITY_BODY_SCHEMAS[op.entityType].safeParse(bodyRaw)
  if (!parsed.success) {
    return {
      opId: op.opId,
      status: 'rejected',
      entityType: op.entityType,
      entityId: op.entityId,
      code: 'VALIDATION_FAILED',
    }
  }
  const serialized = JSON.stringify(parsed.data)
  const byteLength = utf8Bytes(serialized)
  if (byteLength < 2 || byteLength > MAX_BODY_BYTES) {
    return {
      opId: op.opId,
      status: 'rejected',
      entityType: op.entityType,
      entityId: op.entityId,
      code: 'VALIDATION_FAILED',
    }
  }

  const refs = parentRefsFor(op.entityType, parsed.data)
  const parentRead = parentReadStatement(libraryId, refs)

  try {
    if (op.baseRevision === null) {
      const parentGuard = parentLiveClause(refs, 6)
      const statements: [string, ...unknown[]][] = [
        [
          `INSERT INTO sync_changes (library_id, entity_type, entity_id, revision, change_type, created_at, op_id)
           SELECT ?1, ?2, ?3, 1, 'upsert', ?4, ?5
           WHERE NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
             AND NOT EXISTS (SELECT 1 FROM entities WHERE library_id = ?1 AND entity_id = ?3)
             ${parentGuard.sql}
           RETURNING seq`,
          libraryId,
          op.entityType,
          op.entityId,
          now,
          op.opId,
          ...parentGuard.params,
        ],
        [
          `INSERT INTO entities (library_id, entity_id, entity_type, revision, data, changed_seq, created_at, updated_at, deleted_at)
           SELECT ?1, ?3, ?2, 1, ?6, sc.seq, ?4, ?4, NULL
           FROM sync_changes sc
           WHERE sc.library_id = ?1 AND sc.op_id = ?5
             AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
             AND NOT EXISTS (SELECT 1 FROM entities WHERE library_id = ?1 AND entity_id = ?3)`,
          libraryId,
          op.entityType,
          op.entityId,
          now,
          op.opId,
          serialized,
        ],
        [
          `INSERT INTO library_sync_state (library_id, head_seq, min_cursor, updated_at)
         SELECT ?1, sc.seq, 0, ?2
         FROM sync_changes sc
         WHERE sc.library_id = ?1 AND sc.op_id = ?3
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?3)
         ON CONFLICT(library_id) DO UPDATE SET
           head_seq = max(library_sync_state.head_seq, excluded.head_seq),
           updated_at = max(library_sync_state.updated_at, excluded.updated_at)`,
          libraryId,
          now,
          op.opId,
        ],
        [
          `INSERT INTO applied_operations (library_id, op_id, entity_type, entity_id, revision, seq, deleted_at, created_at)
           SELECT ?1, ?5, ?2, ?3, 1, sc.seq, NULL, ?4
           FROM sync_changes sc
           WHERE sc.library_id = ?1 AND sc.op_id = ?5
             AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)`,
          libraryId,
          op.entityType,
          op.entityId,
          now,
          op.opId,
        ],
        [
          `SELECT entity_type AS entityType, entity_id AS entityId, revision, seq, deleted_at AS deletedAt
           FROM applied_operations WHERE library_id = ?1 AND op_id = ?2`,
          libraryId,
          op.opId,
        ],
        [
          `SELECT entity_type AS entityType, revision, data, updated_at AS updatedAt, deleted_at AS deletedAt
           FROM entities WHERE library_id = ?1 AND entity_id = ?2`,
          libraryId,
          op.entityId,
        ],
        ...(parentRead === null ? [] : [parentRead]),
      ]
      const results = await rawBatch(db, statements)
      const insertedSeq = rowsOf<{ seq: number }>(results[0])[0]?.seq
      if (insertedSeq !== undefined) {
        return {
          opId: op.opId,
          status: 'accepted',
          entityType: op.entityType,
          entityId: op.entityId,
          revision: 1,
          seq: String(insertedSeq),
          updatedAt: now,
          deletedAt: null,
        }
      }
      const applied = rowsOf<AppliedRow>(results[4])[0]
      if (applied !== undefined) return alreadyAppliedReceipt(op, applied)

      const existing = rowsOf<EntityRow>(results[5])[0]
      if (existing !== undefined && existing.entityType !== op.entityType) {
        return {
          opId: op.opId,
          status: 'rejected',
          entityType: op.entityType,
          entityId: op.entityId,
          code: 'VALIDATION_FAILED',
        }
      }
      const parentRows = parentRead === null ? [] : rowsOf<ParentRow>(results[6])
      const parentOutcome = classifyParentFailure(op, refs, parentRows, existing, serialized)
      if (parentOutcome !== null) return parentOutcome

      if (existing !== undefined) {
        return {
          opId: op.opId,
          status: 'conflict',
          entityType: op.entityType,
          entityId: op.entityId,
          conflictReason: existing.deletedAt !== null ? 'deleted' : 'revision-mismatch',
          serverRevision: existing.revision,
          serverUpdatedAt: existing.updatedAt,
          serverDeletedAt: existing.deletedAt,
          serverData: existing.data,
        }
      }
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'UNPROCESSABLE_ENTITY',
      }
    }

    // Update (baseRevision >= 1)
    const nextRev = op.baseRevision + 1
    const parentGuard = parentLiveClause(refs, 8)
    const statements: [string, ...unknown[]][] = [
      [
        `INSERT INTO sync_changes (library_id, entity_type, entity_id, revision, change_type, created_at, op_id)
         SELECT ?1, ?2, ?3, ?6, 'upsert', ?4, ?5
         WHERE NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
           AND EXISTS (
             SELECT 1 FROM entities
             WHERE library_id = ?1 AND entity_id = ?3 AND entity_type = ?2
               AND revision = ?7 AND deleted_at IS NULL
           )
           ${parentGuard.sql}
         RETURNING seq`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
        nextRev,
        op.baseRevision,
        ...parentGuard.params,
      ],
      [
        `UPDATE entities
         SET revision = ?6,
             data = ?8,
             changed_seq = (SELECT seq FROM sync_changes WHERE library_id = ?1 AND op_id = ?5),
             updated_at = ?4
         WHERE library_id = ?1 AND entity_id = ?3 AND entity_type = ?2
           AND revision = ?7 AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
           AND EXISTS (SELECT 1 FROM sync_changes WHERE library_id = ?1 AND op_id = ?5)`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
        nextRev,
        op.baseRevision,
        serialized,
      ],
      [
        `INSERT INTO library_sync_state (library_id, head_seq, min_cursor, updated_at)
         SELECT ?1, sc.seq, 0, ?2
         FROM sync_changes sc
         WHERE sc.library_id = ?1 AND sc.op_id = ?3
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?3)
         ON CONFLICT(library_id) DO UPDATE SET
           head_seq = max(library_sync_state.head_seq, excluded.head_seq),
           updated_at = max(library_sync_state.updated_at, excluded.updated_at)`,
        libraryId,
        now,
        op.opId,
      ],
      [
        `INSERT INTO applied_operations (library_id, op_id, entity_type, entity_id, revision, seq, deleted_at, created_at)
         SELECT ?1, ?5, ?2, ?3, ?6, sc.seq, NULL, ?4
         FROM sync_changes sc
         WHERE sc.library_id = ?1 AND sc.op_id = ?5
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
        nextRev,
      ],
      [
        `SELECT entity_type AS entityType, entity_id AS entityId, revision, seq, deleted_at AS deletedAt
         FROM applied_operations WHERE library_id = ?1 AND op_id = ?2`,
        libraryId,
        op.opId,
      ],
      [
        `SELECT entity_type AS entityType, revision, data, updated_at AS updatedAt, deleted_at AS deletedAt
         FROM entities WHERE library_id = ?1 AND entity_id = ?2`,
        libraryId,
        op.entityId,
      ],
      ...(parentRead === null ? [] : [parentRead]),
    ]
    const results = await rawBatch(db, statements)
    const insertedSeq = rowsOf<{ seq: number }>(results[0])[0]?.seq
    if (insertedSeq !== undefined) {
      return {
        opId: op.opId,
        status: 'accepted',
        entityType: op.entityType,
        entityId: op.entityId,
        revision: nextRev,
        seq: String(insertedSeq),
        updatedAt: now,
        deletedAt: null,
      }
    }
    const applied = rowsOf<AppliedRow>(results[4])[0]
    if (applied !== undefined) return alreadyAppliedReceipt(op, applied)

    const existing = rowsOf<EntityRow>(results[5])[0]
    if (existing !== undefined && existing.entityType !== op.entityType) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'VALIDATION_FAILED',
      }
    }
    const parentRows = parentRead === null ? [] : rowsOf<ParentRow>(results[6])
    const parentOutcome = classifyParentFailure(op, refs, parentRows, existing, serialized)
    if (parentOutcome !== null) return parentOutcome

    if (existing === undefined) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'NOT_FOUND',
      }
    }
    return {
      opId: op.opId,
      status: 'conflict',
      entityType: op.entityType,
      entityId: op.entityId,
      conflictReason: existing.deletedAt !== null ? 'deleted' : 'revision-mismatch',
      serverRevision: existing.revision,
      serverUpdatedAt: existing.updatedAt,
      serverDeletedAt: existing.deletedAt,
      serverData: existing.data,
    }
  } catch (error: unknown) {
    if (isConstraintError(error)) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'UNPROCESSABLE_ENTITY',
      }
    }
    throw new ApiError('SERVICE_UNAVAILABLE', 'D1_ERROR')
  }
}

async function applyDeleteOperation(
  db: Db,
  libraryId: string,
  op: PushOperation,
  now: number,
): Promise<PushReceipt> {
  try {
    if (op.baseRevision === null) {
      const results = await rawBatch(db, [
        [
          `INSERT INTO applied_operations (library_id, op_id, entity_type, entity_id, revision, seq, deleted_at, created_at)
           SELECT ?1, ?5, ?2, ?3, 0, 0, ?4, ?4
           WHERE NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
             AND NOT EXISTS (SELECT 1 FROM entities WHERE library_id = ?1 AND entity_id = ?3)
           RETURNING seq`,
          libraryId,
          op.entityType,
          op.entityId,
          now,
          op.opId,
        ],
        [
          `INSERT INTO applied_operations (library_id, op_id, entity_type, entity_id, revision, seq, deleted_at, created_at)
           SELECT ?1, ?5, ?2, ?3, e.revision, e.changed_seq, e.deleted_at, ?4
           FROM entities e
           WHERE e.library_id = ?1 AND e.entity_id = ?3 AND e.entity_type = ?2 AND e.deleted_at IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
           RETURNING revision, seq, deleted_at AS deletedAt`,
          libraryId,
          op.entityType,
          op.entityId,
          now,
          op.opId,
        ],
        [
          `SELECT entity_type AS entityType, entity_id AS entityId, revision, seq, deleted_at AS deletedAt
           FROM applied_operations WHERE library_id = ?1 AND op_id = ?2`,
          libraryId,
          op.opId,
        ],
        [
          `SELECT entity_type AS entityType, revision, data, updated_at AS updatedAt, deleted_at AS deletedAt
           FROM entities WHERE library_id = ?1 AND entity_id = ?2`,
          libraryId,
          op.entityId,
        ],
      ])
      if (rowsOf<{ seq: number }>(results[0]).length > 0) {
        return {
          opId: op.opId,
          status: 'accepted',
          entityType: op.entityType,
          entityId: op.entityId,
          revision: null,
          seq: null,
          updatedAt: now,
          deletedAt: now,
        }
      }
      const converged = rowsOf<{ revision: number; seq: number; deletedAt: number | null }>(
        results[1],
      )[0]
      if (converged !== undefined) {
        return {
          opId: op.opId,
          status: 'accepted',
          entityType: op.entityType,
          entityId: op.entityId,
          revision: converged.revision,
          seq: String(converged.seq),
          updatedAt: converged.deletedAt ?? now,
          deletedAt: converged.deletedAt,
        }
      }
      const applied = rowsOf<AppliedRow>(results[2])[0]
      if (applied !== undefined) return alreadyAppliedReceipt(op, applied)

      const existing = rowsOf<EntityRow>(results[3])[0]
      if (existing === undefined || existing.entityType !== op.entityType) {
        return {
          opId: op.opId,
          status: 'rejected',
          entityType: op.entityType,
          entityId: op.entityId,
          code: 'VALIDATION_FAILED',
        }
      }
      return {
        opId: op.opId,
        status: 'conflict',
        entityType: op.entityType,
        entityId: op.entityId,
        conflictReason: 'revision-mismatch',
        serverRevision: existing.revision,
        serverUpdatedAt: existing.updatedAt,
        serverDeletedAt: existing.deletedAt,
        serverData: existing.data,
      }
    }

    // Delete with baseRevision >= 1
    const nextRev = op.baseRevision + 1
    const childGuard = noLiveChildrenClause(op.entityType)
    const statements: [string, ...unknown[]][] = [
      [
        `INSERT INTO sync_changes (library_id, entity_type, entity_id, revision, change_type, created_at, op_id)
         SELECT ?1, ?2, ?3, ?6, 'delete', ?4, ?5
         WHERE NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
           AND EXISTS (
             SELECT 1 FROM entities
             WHERE library_id = ?1 AND entity_id = ?3 AND entity_type = ?2
               AND revision = ?7 AND deleted_at IS NULL
           )
           ${childGuard.sql}
         RETURNING seq`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
        nextRev,
        op.baseRevision,
      ],
      [
        `UPDATE entities
         SET revision = ?6,
             changed_seq = (SELECT seq FROM sync_changes WHERE library_id = ?1 AND op_id = ?5),
             updated_at = ?4,
             deleted_at = ?4
         WHERE library_id = ?1 AND entity_id = ?3 AND entity_type = ?2
           AND revision = ?7 AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
           AND EXISTS (SELECT 1 FROM sync_changes WHERE library_id = ?1 AND op_id = ?5)`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
        nextRev,
        op.baseRevision,
      ],
      [
        `INSERT INTO library_sync_state (library_id, head_seq, min_cursor, updated_at)
         SELECT ?1, sc.seq, 0, ?2
         FROM sync_changes sc
         WHERE sc.library_id = ?1 AND sc.op_id = ?3
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?3)
         ON CONFLICT(library_id) DO UPDATE SET
           head_seq = max(library_sync_state.head_seq, excluded.head_seq),
           updated_at = max(library_sync_state.updated_at, excluded.updated_at)`,
        libraryId,
        now,
        op.opId,
      ],
      [
        `INSERT INTO applied_operations (library_id, op_id, entity_type, entity_id, revision, seq, deleted_at, created_at)
         SELECT ?1, ?5, ?2, ?3, ?6, sc.seq, ?4, ?4
         FROM sync_changes sc
         WHERE sc.library_id = ?1 AND sc.op_id = ?5
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
        nextRev,
      ],
      [
        `INSERT INTO applied_operations (library_id, op_id, entity_type, entity_id, revision, seq, deleted_at, created_at)
         SELECT ?1, ?5, ?2, ?3, e.revision, e.changed_seq, e.deleted_at, ?4
         FROM entities e
         WHERE e.library_id = ?1 AND e.entity_id = ?3 AND e.entity_type = ?2 AND e.deleted_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?5)
         RETURNING revision, seq, deleted_at AS deletedAt`,
        libraryId,
        op.entityType,
        op.entityId,
        now,
        op.opId,
      ],
      [
        `SELECT entity_type AS entityType, entity_id AS entityId, revision, seq, deleted_at AS deletedAt
         FROM applied_operations WHERE library_id = ?1 AND op_id = ?2`,
        libraryId,
        op.opId,
      ],
      [
        `SELECT entity_type AS entityType, revision, data, updated_at AS updatedAt, deleted_at AS deletedAt
         FROM entities WHERE library_id = ?1 AND entity_id = ?2`,
        libraryId,
        op.entityId,
      ],
      ...(childGuard.checkSql === null
        ? []
        : [[childGuard.checkSql, libraryId, op.entityId] as [string, ...unknown[]]]),
    ]
    const results = await rawBatch(db, statements)
    const insertedSeq = rowsOf<{ seq: number }>(results[0])[0]?.seq
    if (insertedSeq !== undefined) {
      return {
        opId: op.opId,
        status: 'accepted',
        entityType: op.entityType,
        entityId: op.entityId,
        revision: nextRev,
        seq: String(insertedSeq),
        updatedAt: now,
        deletedAt: now,
      }
    }
    const converged = rowsOf<{ revision: number; seq: number; deletedAt: number | null }>(
      results[4],
    )[0]
    if (converged !== undefined) {
      return {
        opId: op.opId,
        status: 'accepted',
        entityType: op.entityType,
        entityId: op.entityId,
        revision: converged.revision,
        seq: String(converged.seq),
        updatedAt: converged.deletedAt ?? now,
        deletedAt: converged.deletedAt,
      }
    }
    const applied = rowsOf<AppliedRow>(results[5])[0]
    if (applied !== undefined) return alreadyAppliedReceipt(op, applied)

    const existing = rowsOf<EntityRow>(results[6])[0]
    if (existing === undefined) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'NOT_FOUND',
      }
    }
    if (existing.entityType !== op.entityType) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'VALIDATION_FAILED',
      }
    }
    const hasLiveChildren =
      childGuard.checkSql !== null && rowsOf<{ hasLive: number }>(results[7]).length > 0
    return {
      opId: op.opId,
      status: 'conflict',
      entityType: op.entityType,
      entityId: op.entityId,
      conflictReason: hasLiveChildren ? 'live-children' : 'revision-mismatch',
      serverRevision: existing.revision,
      serverUpdatedAt: existing.updatedAt,
      serverDeletedAt: existing.deletedAt,
      serverData: existing.data,
    }
  } catch (error: unknown) {
    if (isConstraintError(error)) {
      return {
        opId: op.opId,
        status: 'rejected',
        entityType: op.entityType,
        entityId: op.entityId,
        code: 'UNPROCESSABLE_ENTITY',
      }
    }
    throw new ApiError('SERVICE_UNAVAILABLE', 'D1_ERROR')
  }
}

export async function pushSyncOperations(
  db: Db,
  userId: string,
  request: PushRequest,
  now: number,
): Promise<PushResponse> {
  const receipts: PushReceipt[] = []
  let anyCommitted = false
  for (const op of request.operations) {
    const receipt =
      op.mutation.op === 'put'
        ? await applyPutOperation(db, request.libraryId, op, op.mutation.body, now)
        : await applyDeleteOperation(db, request.libraryId, op, now)
    if (receipt.status === 'accepted' || receipt.status === 'already-applied') {
      anyCommitted = true
    }
    receipts.push(receipt)
  }

  const finalStatements: [string, ...unknown[]][] = []
  if (anyCommitted) {
    finalStatements.push([
      `UPDATE devices
       SET last_sync_at = max(coalesce(last_sync_at, 0), ?3),
           updated_at = max(updated_at, ?3)
       WHERE user_id = ?1 AND id = ?2`,
      userId,
      request.deviceId,
      now,
    ])
  }
  finalStatements.push([HEAD_SQL, request.libraryId])
  const finalResults = await runBatch(db, finalStatements)
  const headRow = rowsOf<{ head: number }>(finalResults.at(-1))[0]
  return {
    libraryId: request.libraryId,
    serverTime: now,
    head: String(headRow?.head ?? 0),
    receipts,
  }
}

/** Single consistent D1 read batch for incremental change pulls (strictly read-only, AM1). */
export async function readSyncChanges(
  db: Db,
  libraryId: string,
  cursor: number,
): Promise<ChangesResponse> {
  const [headRes, minRes, countRes, pageRes] = await runBatch(db, [
    [HEAD_SQL, libraryId],
    [MIN_CURSOR_SQL, libraryId],
    [CHANGE_COUNT_SQL, libraryId, cursor],
    [CHANGE_PAGE_SQL, libraryId, cursor],
  ])
  const head = rowsOf<{ head: number }>(headRes)[0]?.head ?? 0
  const minCursor = rowsOf<{ minCursor: number }>(minRes)[0]?.minCursor ?? 0
  if (cursor > head) throw new ApiError('VALIDATION_FAILED')
  if (cursor < minCursor) throw new ApiError('CURSOR_EXPIRED')

  const candidateCount = rowsOf<{ n: number }>(countRes)[0]?.n ?? 0
  const items: ChangeItem[] = rowsOf<ChangeRow>(pageRes).map((row) => ({
    type: EntityTypeSchema.parse(row.type),
    id: row.id,
    revision: row.revision,
    seq: String(row.seq),
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
    changeType: row.deletedAt === null ? 'upsert' : 'delete',
    data: row.data,
    lastOpId: row.lastOpId,
  }))
  const hasMore = candidateCount > items.length
  const last = items.at(-1)
  const nextCursor = hasMore && last !== undefined ? last.seq : String(head)
  return {
    libraryId,
    cursor: nextCursor,
    head: String(head),
    hasMore,
    items,
  }
}

/**
 * Atomic, bounded change-log compaction helper (C3 PLAN.md §2.3, AM1). Clamps `min_cursor <= head`,
 * preserves `head_seq`, and removes `sync_changes` + `applied_operations` strictly below `min_cursor`.
 * Not invoked automatically in production during C3.
 */
export async function compactSyncHistory(
  db: Db,
  libraryId: string,
  requestedMinCursor: number,
  now: number,
): Promise<{ readonly headSeq: number; readonly minCursor: number }> {
  const results = await runBatch(db, [
    [
      `WITH cur AS (
         SELECT max(
           coalesce((SELECT max(seq) FROM sync_changes WHERE library_id = ?1), 0),
           coalesce((SELECT head_seq FROM library_sync_state WHERE library_id = ?1), 0)
         ) AS h
       )
       INSERT INTO library_sync_state (library_id, head_seq, min_cursor, updated_at)
       SELECT ?1, cur.h, min(max(?2, 0), cur.h), ?3 FROM cur WHERE 1 = 1
       ON CONFLICT(library_id) DO UPDATE SET
         head_seq = max(library_sync_state.head_seq, excluded.head_seq),
         min_cursor = max(library_sync_state.min_cursor, excluded.min_cursor),
         updated_at = max(library_sync_state.updated_at, excluded.updated_at)`,
      libraryId,
      Math.max(0, Math.floor(requestedMinCursor)),
      now,
    ],
    [
      `DELETE FROM applied_operations
       WHERE library_id = ?1 AND seq > 0
         AND seq < coalesce((SELECT min_cursor FROM library_sync_state WHERE library_id = ?1), 0)`,
      libraryId,
    ],
    [
      `DELETE FROM sync_changes
       WHERE library_id = ?1
         AND seq < coalesce((SELECT min_cursor FROM library_sync_state WHERE library_id = ?1), 0)`,
      libraryId,
    ],
    [
      `SELECT head_seq AS headSeq, min_cursor AS minCursor
       FROM library_sync_state WHERE library_id = ?1`,
      libraryId,
    ],
  ])
  const row = rowsOf<{ headSeq: number; minCursor: number }>(results[3])[0]
  return { headSeq: row?.headSeq ?? 0, minCursor: row?.minCursor ?? 0 }
}

/**
 * Atomic receipt pruning helper (C3 PLAN.md §2.3, AM1): clears `sync_changes.op_id = NULL` in the
 * exact same D1 batch as deleting old `applied_operations`, strictly maintaining the invariant
 * `sync_changes.op_id IS NOT NULL <=> (library_id, op_id) exists in applied_operations`.
 */
export async function pruneAppliedOperations(
  db: Db,
  libraryId: string,
  olderThanMs: number,
): Promise<void> {
  await runBatch(db, [
    [
      `UPDATE sync_changes
       SET op_id = NULL
       WHERE library_id = ?1
         AND op_id IN (
           SELECT op_id FROM applied_operations WHERE library_id = ?1 AND created_at < ?2
         )`,
      libraryId,
      olderThanMs,
    ],
    [
      `DELETE FROM applied_operations WHERE library_id = ?1 AND created_at < ?2`,
      libraryId,
      olderThanMs,
    ],
  ])
}
