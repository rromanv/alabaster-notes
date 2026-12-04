import { sql } from 'drizzle-orm'
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * A2 server tables (PLAN.md §8). IDs are lowercase UUIDs; timestamps are integer milliseconds.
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
