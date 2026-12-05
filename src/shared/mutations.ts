import { z } from 'zod'

import { ENTITY_BODY_SCHEMAS, EntityTypeSchema, type EntityBody, type EntityType } from './entities'
import { IdSchema } from './ids'

/**
 * Outbox mutations (B2 PLAN.md §4.3). A put carries the entity's whole body; a delete carries
 * nothing, because the record stays as a tombstone.
 *
 * Coalescing contract for C3: one transaction writes an entity and its outbox entry together. If
 * an unsent entry (`pending`, `attempts === 0`) already exists for the same entity, it is updated
 * in place: the mutation becomes the latest one and gets a new `opId`, while the original
 * `baseRevision` and `createdAt` stay. So at most one unsent entry exists per entity, and its
 * `baseRevision` is the last server revision the device saw.
 */
export const PutMutationSchema = z.strictObject({ op: z.literal('put'), body: z.unknown() })

export const DeleteMutationSchema = z.strictObject({ op: z.literal('delete') })

export const MutationSchema = z.discriminatedUnion('op', [PutMutationSchema, DeleteMutationSchema])

export type Mutation<T extends EntityType = EntityType> =
  | { readonly op: 'put'; readonly body: EntityBody<T> }
  | { readonly op: 'delete' }

export const OutboxOperationSchema = z
  .strictObject({
    opId: IdSchema,
    entityType: EntityTypeSchema,
    entityId: IdSchema,
    baseRevision: z.number().int().positive().nullable(),
    mutation: MutationSchema,
  })
  .superRefine((operation, ctx) => {
    if (operation.mutation.op !== 'put') return
    const parsed = ENTITY_BODY_SCHEMAS[operation.entityType].safeParse(operation.mutation.body)
    if (!parsed.success) {
      ctx.addIssue({ code: 'custom', path: ['mutation', 'body'], message: 'Invalid body.' })
    }
  })

export type OutboxOperation = z.infer<typeof OutboxOperationSchema>
