import { z } from 'zod'

import { EntityTypeSchema } from '../entities'
import { IdSchema } from '../ids'
import { MutationSchema } from '../mutations'
import { CursorSchema } from './snapshot'

/** Bounded push & incremental pull contracts (C3 PLAN.md §2.2, SYN-02..SYN-06). */
export const PUSH_MAX_OPERATIONS = 25
export const PUSH_MAX_REQUEST_BYTES = 512_000
export const PUSH_TARGET_PAYLOAD_BYTES = 262_144
export const CHANGES_PAGE_ITEMS = 100
export const CHANGES_PAGE_BYTES = 262_144

export const PushOperationSchema = z.strictObject({
  opId: IdSchema,
  entityType: EntityTypeSchema,
  entityId: IdSchema,
  baseRevision: z.number().int().positive().nullable(),
  mutation: MutationSchema,
})

export type PushOperation = z.infer<typeof PushOperationSchema>

export const PushRequestSchema = z
  .strictObject({
    libraryId: IdSchema,
    deviceId: IdSchema,
    operations: z.array(PushOperationSchema).min(1).max(PUSH_MAX_OPERATIONS),
  })
  .superRefine((req, ctx) => {
    const seen = new Set<string>()
    for (let i = 0; i < req.operations.length; i += 1) {
      const op = req.operations[i]
      if (op === undefined) continue
      if (seen.has(op.opId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['operations', i, 'opId'],
          message: 'Duplicate opId in push batch.',
        })
      }
      seen.add(op.opId)
    }
  })

export type PushRequest = z.infer<typeof PushRequestSchema>

export const ConflictReasonSchema = z.enum([
  'revision-mismatch',
  'deleted',
  'live-children',
  'parent-deleted',
])

export type ConflictReason = z.infer<typeof ConflictReasonSchema>

export const PushAcceptedReceiptSchema = z.strictObject({
  opId: IdSchema,
  status: z.literal('accepted'),
  entityType: EntityTypeSchema,
  entityId: IdSchema,
  revision: z.number().int().positive().nullable(),
  seq: CursorSchema.nullable(),
  updatedAt: z.number().int().nonnegative(),
  deletedAt: z.number().int().nonnegative().nullable(),
})

export const PushAlreadyAppliedReceiptSchema = z.strictObject({
  opId: IdSchema,
  status: z.literal('already-applied'),
  entityType: EntityTypeSchema,
  entityId: IdSchema,
  revision: z.number().int().positive().nullable(),
  seq: CursorSchema.nullable(),
  deletedAt: z.number().int().nonnegative().nullable(),
})

export const PushConflictReceiptSchema = z.strictObject({
  opId: IdSchema,
  status: z.literal('conflict'),
  entityType: EntityTypeSchema,
  entityId: IdSchema,
  conflictReason: ConflictReasonSchema,
  serverRevision: z.number().int().positive().nullable(),
  serverUpdatedAt: z.number().int().nonnegative(),
  serverDeletedAt: z.number().int().nonnegative().nullable(),
  serverData: z.string().min(2),
})

export const PushRejectedReceiptSchema = z.strictObject({
  opId: IdSchema,
  status: z.literal('rejected'),
  entityType: EntityTypeSchema,
  entityId: IdSchema,
  code: z.enum(['VALIDATION_FAILED', 'NOT_FOUND', 'UNPROCESSABLE_ENTITY']),
})

export const PushReceiptSchema = z.discriminatedUnion('status', [
  PushAcceptedReceiptSchema,
  PushAlreadyAppliedReceiptSchema,
  PushConflictReceiptSchema,
  PushRejectedReceiptSchema,
])

export type PushReceipt = z.infer<typeof PushReceiptSchema>

export const PushResponseSchema = z.strictObject({
  libraryId: IdSchema,
  serverTime: z.number().int().nonnegative(),
  head: CursorSchema,
  receipts: z.array(PushReceiptSchema),
})

export type PushResponse = z.infer<typeof PushResponseSchema>

export const ChangesQuerySchema = z.strictObject({
  libraryId: IdSchema,
  cursor: CursorSchema,
})

export type ChangesQuery = z.infer<typeof ChangesQuerySchema>

export const ChangeItemSchema = z.strictObject({
  type: EntityTypeSchema,
  id: IdSchema,
  revision: z.number().int().positive(),
  seq: CursorSchema,
  updatedAt: z.number().int().nonnegative(),
  deletedAt: z.number().int().nonnegative().nullable(),
  changeType: z.enum(['upsert', 'delete']),
  data: z.string().min(2),
  lastOpId: IdSchema.nullable(),
})

export type ChangeItem = z.infer<typeof ChangeItemSchema>

export const ChangesResponseSchema = z.strictObject({
  libraryId: IdSchema,
  cursor: CursorSchema,
  head: CursorSchema,
  hasMore: z.boolean(),
  items: z.array(ChangeItemSchema),
})

export type ChangesResponse = z.infer<typeof ChangesResponseSchema>
