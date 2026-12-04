import { z } from 'zod'

/** Stable entity IDs are lowercase UUIDs (PLAN.md §8). */
export const IdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

export type Id = z.infer<typeof IdSchema>
