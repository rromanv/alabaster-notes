import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

/**
 * Server tables (A2 PLAN.md §8; A3 PLAN.md §3.1). IDs are lowercase UUIDs; timestamps are integer milliseconds.
 * Every column is NOT NULL unless stated.
 */

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('users_email_unique').on(table.email),
    check('users_status_check', sql`${table.status} IN ('active', 'disabled')`),
    check(
      'users_email_check',
      sql`${table.email} = lower(${table.email}) AND length(${table.email}) BETWEEN 3 AND 254`,
    ),
  ],
)

export const userIdentities = sqliteTable(
  'user_identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    /** The email as verified when the identity was linked. */
    email: text('email').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('user_identities_issuer_subject_unique').on(table.issuer, table.subject),
    uniqueIndex('user_identities_user_issuer_unique').on(table.userId, table.issuer),
    check(
      'user_identities_key_check',
      sql`length(${table.issuer}) > 0 AND length(${table.subject}) BETWEEN 1 AND 255`,
    ),
  ],
)

export const libraries = sqliteTable(
  'libraries',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /** Nullable: set when the library is deleted (tombstone). */
    deletedAt: integer('deleted_at'),
  },
  (table) => [
    index('libraries_owner_deleted_idx').on(table.ownerUserId, table.deletedAt),
    check('libraries_name_check', sql`length(${table.name}) BETWEEN 1 AND 120`),
  ],
)

/** The `entity_type` values the client syncs (src/shared/entities.ts ENTITY_TYPES). */
const ENTITY_TYPE_CHECK = sql.raw(
  `IN ('song', 'arrangement', 'setlist', 'setlistEntry', 'tag', 'songTag')`,
)

/** Enrolled devices. Device IDs are scoped to their user, so they can never collide across users. */
export const devices = sqliteTable(
  'devices',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    id: text('id').notNull(),
    label: text('label').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /** Nullable: set by sync (C3). */
    lastSyncAt: integer('last_sync_at'),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    check('devices_label_check', sql`length(${table.label}) BETWEEN 1 AND 60`),
  ],
)

/**
 * Every synced library entity, one row each. `data` is the body as JSON text, validated by shared
 * Zod where it is written and where it is read; the server never queries its fields.
 */
export const entities = sqliteTable(
  'entities',
  {
    libraryId: text('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'restrict' }),
    entityId: text('entity_id').notNull(),
    entityType: text('entity_type').notNull(),
    revision: integer('revision').notNull(),
    data: text('data').notNull(),
    /** The `sync_changes.seq` of this entity's latest change. */
    changedSeq: integer('changed_seq').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /** Nullable: tombstone time. */
    deletedAt: integer('deleted_at'),
  },
  (table) => [
    primaryKey({ columns: [table.libraryId, table.entityId] }),
    index('entities_library_changed_seq_idx').on(table.libraryId, table.changedSeq),
    check('entities_type_check', sql`${table.entityType} ${ENTITY_TYPE_CHECK}`),
    check('entities_revision_check', sql`${table.revision} >= 1 AND ${table.changedSeq} >= 1`),
    check(
      'entities_data_check',
      sql`length(CAST(${table.data} AS BLOB)) BETWEEN 2 AND 65536 AND json_valid(${table.data}) AND json_type(${table.data}) = 'object'`,
    ),
  ],
)

/** The library change log. `seq` is the sync cursor; AUTOINCREMENT keeps it monotonic. */
export const syncChanges = sqliteTable(
  'sync_changes',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    libraryId: text('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'restrict' }),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    revision: integer('revision').notNull(),
    changeType: text('change_type', { enum: ['upsert', 'delete'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    /** Nullable: client operation ID that produced this change (C3); NULL for legacy rows. */
    opId: text('op_id'),
  },
  (table) => [
    index('sync_changes_library_seq_idx').on(table.libraryId, table.seq),
    uniqueIndex('sync_changes_library_op_unique').on(table.libraryId, table.opId),
    check('sync_changes_type_check', sql`${table.entityType} ${ENTITY_TYPE_CHECK}`),
    check('sync_changes_change_check', sql`${table.changeType} IN ('upsert', 'delete')`),
  ],
)

/** Committed sync operation receipts for strict server-side idempotency (C3 PLAN.md §2.1). */
export const appliedOperations = sqliteTable(
  'applied_operations',
  {
    libraryId: text('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'restrict' }),
    opId: text('op_id').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    revision: integer('revision').notNull(),
    seq: integer('seq').notNull(),
    deletedAt: integer('deleted_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.libraryId, table.opId] }),
    index('applied_operations_library_created_idx').on(table.libraryId, table.createdAt),
    check('applied_operations_type_check', sql`${table.entityType} ${ENTITY_TYPE_CHECK}`),
    check('applied_operations_rev_seq_check', sql`${table.revision} >= 0 AND ${table.seq} >= 0`),
  ],
)

/** Per-library monotonic high-water head and minimum available sync cursor (C3 PLAN.md §2.1). */
export const librarySyncState = sqliteTable(
  'library_sync_state',
  {
    libraryId: text('library_id')
      .primaryKey()
      .references(() => libraries.id, { onDelete: 'restrict' }),
    headSeq: integer('head_seq').notNull().default(0),
    minCursor: integer('min_cursor').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    check(
      'library_sync_state_bounds_check',
      sql`${table.headSeq} >= 0 AND ${table.minCursor} >= 0 AND ${table.minCursor} <= ${table.headSeq}`,
    ),
  ],
)

// Fresh namespace only. The migration cannot provision an epoch or grant any budget.
const scope = () =>
  text('library_id')
    .notNull()
    .references(() => libraries.id, { onDelete: 'restrict' })

export const syncControl = sqliteTable(
  'sync_v2_control',
  {
    libraryId: scope().primaryKey(),
    epoch: text('epoch').notNull(),
    phase: text('phase').notNull(),
    expiresAt: integer('expires_at').notNull(),
    writesLeft: integer('writes_left').notNull(),
    bytesLeft: integer('bytes_left').notNull(),
    readsLeft: integer('reads_left').notNull(),
    requestsLeft: integer('requests_left').notNull(),
    assertion: integer('assertion').notNull(),
  },
  (table) => [
    check('sync_v2_phase', sql`${table.phase} IN ('sealed','ready','paused')`),
    check(
      'sync_v2_budget',
      sql`${table.writesLeft} BETWEEN 0 AND 50000 AND ${table.bytesLeft} >= 0 AND ${table.readsLeft} BETWEEN 0 AND 2500000 AND ${table.requestsLeft} BETWEEN 0 AND 50000`,
    ),
    check('sync_v2_assertion', sql`${table.assertion} = 1`),
  ],
)

export const syncHeads = sqliteTable(
  'sync_v2_heads',
  {
    libraryId: scope().primaryKey(),
    head: integer('head').notNull(),
    members: integer('members').notNull(),
    outcomes: integer('outcomes').notNull(),
  },
  (table) => [
    check(
      'sync_v2_bounds',
      sql`${table.head} >= ${table.members} AND ${table.members} >= 0 AND ${table.outcomes} >= 0`,
    ),
  ],
)

export const syncKeys = sqliteTable(
  'sync_v2_keys',
  {
    libraryId: scope(),
    id: text('id').notNull(),
    type: text('type').notNull(),
    firstSeq: integer('first_seq').notNull(),
    latest: integer('latest').notNull(),
    activity: integer('activity').notNull(),
    logicalKey: text('logical_key'),
  },
  (table) => [
    primaryKey({ columns: [table.libraryId, table.id] }),
    uniqueIndex('sync_v2_first').on(table.libraryId, table.firstSeq),
    index('sync_v2_logical')
      .on(table.libraryId, table.logicalKey, table.id)
      .where(sql`${table.logicalKey} IS NOT NULL`),
    check('sync_v2_type', sql`${table.type} ${ENTITY_TYPE_CHECK}`),
    check('sync_v2_key_range', sql`${table.firstSeq} > 0 AND ${table.latest} >= ${table.firstSeq}`),
  ],
)

export const syncVersions = sqliteTable(
  'sync_v2_versions',
  {
    libraryId: scope(),
    seq: integer('seq').notNull(),
    id: text('id').notNull(),
    firstSeq: integer('first_seq').notNull(),
    opId: text('op_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    size: integer('size').notNull(),
    facts: text('facts').notNull(),
    bytes: integer('bytes').notNull(),
    body: text('body'),
  },
  (table) => [
    primaryKey({ columns: [table.libraryId, table.seq] }),
    index('sync_v2_history').on(table.libraryId, table.id, table.seq),
    check(
      'sync_v2_size',
      sql`${table.size} BETWEEN 1 AND 25 AND ${table.ordinal} >= 0 AND ${table.ordinal} < ${table.size}`,
    ),
    check(
      'sync_v2_bytes',
      sql`${table.bytes} BETWEEN 0 AND 65536 AND ${table.bytes} = coalesce(length(CAST(${table.body} AS BLOB)),0)`,
    ),
  ],
)

// The directory's latest activity can move past an enrollment cut. Keep an
// indexed child-edit history even when the child moves or becomes a tombstone.
export const syncActivity = sqliteTable(
  'sync_v2_activity',
  {
    libraryId: scope(),
    songId: text('song_id').notNull(),
    seq: integer('seq').notNull(),
    editedAt: integer('edited_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.libraryId, table.songId, table.seq] }),
    check('sync_v2_activity_range', sql`${table.seq} > 0 AND ${table.editedAt} >= 0`),
  ],
)

export const syncEdges = sqliteTable(
  'sync_v2_edges',
  {
    libraryId: scope(),
    child: text('child').notNull(),
    parent: text('parent').notNull(),
    role: text('role').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.libraryId, table.child, table.parent] }),
    index('sync_v2_children').on(table.libraryId, table.parent, table.child),
  ],
)

export const syncLedger = sqliteTable(
  'sync_v2_ledger',
  {
    libraryId: scope(),
    opId: text('op_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    deviceId: text('device_id').notNull(),
    epoch: text('epoch').notNull(),
    digest: text('digest').notNull(),
    outcome: text('outcome').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.libraryId, table.opId] })],
)
