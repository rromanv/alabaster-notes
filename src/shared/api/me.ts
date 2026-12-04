import { z } from 'zod'

import { IdSchema } from '../ids'

export const LibrarySummarySchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1).max(120),
})

/** `GET /api/me` (PLAN.md §6). */
export const MeResponseSchema = z.strictObject({
  user: z.strictObject({
    id: IdSchema,
    email: z.email(),
  }),
  libraries: z.array(LibrarySummarySchema).max(100),
})

export type MeResponse = z.infer<typeof MeResponseSchema>
