import { z } from 'zod'

import { ENTITY_TYPES, EntityTypeSchema, type EntityType } from '../entities'
import { IdSchema } from '../ids'

/**
 * `GET /api/sync/snapshot` (PLAN.md §3.3). The cursor is the library's change-log head when the
 * snapshot began; every later page must repeat it.
 */
export const CursorSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,15})$/)
  .refine((value) => Number.isSafeInteger(Number(value)), 'The cursor is out of range.')

export const SnapshotQuerySchema = z
  .strictObject({
    libraryId: IdSchema,
    cursor: CursorSchema.optional(),
    after: IdSchema.optional(),
  })
  .refine(
    (query) => (query.cursor === undefined) === (query.after === undefined),
    'cursor and after go together.',
  )

export type SnapshotQuery = z.infer<typeof SnapshotQuerySchema>

/** Items per page and the page's body budget in UTF-8 bytes. */
export const SNAPSHOT_PAGE_ITEMS = 100
export const SNAPSHOT_PAGE_BYTES = 262_144

export const SnapshotItemSchema = z.strictObject({
  type: EntityTypeSchema,
  id: IdSchema,
  revision: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
  /** The body as stored JSON text; the client parses and validates it. */
  data: z.string().min(2),
})

export type SnapshotItem = z.infer<typeof SnapshotItemSchema>

const Count = z.number().int().nonnegative()

export const SnapshotTotalsSchema = z.strictObject(
  Object.fromEntries(ENTITY_TYPES.map((type) => [type, Count])) as Record<EntityType, typeof Count>,
)

export type SnapshotTotals = z.infer<typeof SnapshotTotalsSchema>

export const SnapshotPageSchema = z.strictObject({
  libraryId: IdSchema,
  cursor: CursorSchema,
  /** Only on the first page. */
  totals: SnapshotTotalsSchema.nullable(),
  items: z.array(SnapshotItemSchema).max(SNAPSHOT_PAGE_ITEMS),
  next: IdSchema.nullable(),
})

export type SnapshotPage = z.infer<typeof SnapshotPageSchema>
