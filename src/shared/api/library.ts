import { z } from 'zod'

import { IdSchema } from '../ids'

/** `GET /api/libraries/:libraryId` (PLAN.md §6). */
export const LibraryResponseSchema = z.strictObject({
  library: z.strictObject({
    id: IdSchema,
    name: z.string().min(1).max(120),
    createdAt: z.number().int().nonnegative(),
  }),
})

export type LibraryResponse = z.infer<typeof LibraryResponseSchema>
