import { z } from 'zod'

import { isRealCalendarDate } from './date'
import { IdSchema } from './ids'
import { LIMITS } from './limits'

/**
 * Synced entity types and their bodies (PLAN.md §3.1, §4.4). The server stores each body as JSON
 * text and never reads its fields; the client validates it before saving anything.
 *
 * Bodies are loose objects: known fields are required and typed, and unknown fields are kept
 * verbatim, so a field added by a newer build survives on an older one. Keys the envelope owns are
 * rejected, so a body can never override an entity's identity or revision.
 */
export const ENTITY_TYPES = [
  'song',
  'arrangement',
  'setlist',
  'setlistEntry',
  'tag',
  'songTag',
] as const

export const EntityTypeSchema = z.enum(ENTITY_TYPES)

export type EntityType = z.infer<typeof EntityTypeSchema>

export const RESERVED_BODY_KEYS = ['id', 'libraryId', 'revision', 'updatedAt', 'deletedAt'] as const

function noReservedKeys(body: Record<string, unknown>, ctx: z.RefinementCtx): void {
  for (const key of RESERVED_BODY_KEYS) {
    if (Object.hasOwn(body, key)) {
      ctx.addIssue({ code: 'custom', path: [key], message: `"${key}" belongs to the envelope.` })
    }
  }
}

const Text = (max: number) => z.string().min(1).max(max)

/**
 * Song fields added in B2 are optional, so A3 snapshots and older clients stay valid; absent reads
 * as `null`. Wire limits are wide enough for stored data (B2 PLAN.md §3.1); the song form is
 * stricter for new input.
 */
export const SongBodySchema = z
  .looseObject({
    title: Text(LIMITS.title),
    language: z.string().min(1).max(35).nullable(),
    isFavorite: z.boolean(),
    isDraft: z.boolean(),
    isArchived: z.boolean(),
    alternateTitle: Text(LIMITS.alternateTitle).nullable().optional(),
    notes: Text(LIMITS.notes).nullable().optional(),
    sourceReference: Text(LIMITS.sourceReference).nullable().optional(),
  })
  .superRefine(noReservedKeys)

export const ArrangementBodySchema = z
  .looseObject({
    songId: IdSchema,
    name: Text(LIMITS.arrangementName),
    source: z.string().max(LIMITS.chartSource),
    /** Orders a song's arrangements; absent ones follow, by id (B2 PLAN.md §3.1). */
    createdAt: z.number().int().nonnegative().optional(),
  })
  .superRefine(noReservedKeys)

export const CalendarDateSchema = z
  .string()
  .refine(isRealCalendarDate, { error: 'Must be a valid YYYY-MM-DD calendar date.' })

export const SetlistBodySchema = z
  .looseObject({
    name: Text(LIMITS.setlistName),
    date: CalendarDateSchema.nullable().optional(),
    notes: Text(LIMITS.setlistNotes).nullable().optional(),
    isArchived: z.boolean().optional(),
  })
  .superRefine(noReservedKeys)

export const SetlistEntryBodySchema = z
  .looseObject({
    setlistId: IdSchema,
    position: z.number().int().nonnegative(),
    arrangementId: IdSchema,
    keyOverride: z.string().min(1).max(12).nullable(),
    capoOverride: z.number().int().min(0).max(11).nullable(),
    notes: Text(LIMITS.entryNotes).nullable().optional(),
    arrangementName: Text(LIMITS.arrangementName).nullable().optional(),
    songTitle: Text(LIMITS.title).nullable().optional(),
  })
  .superRefine(noReservedKeys)

export const TagBodySchema = z.looseObject({ label: Text(LIMITS.tag) }).superRefine(noReservedKeys)

export const SongTagBodySchema = z
  .looseObject({ songId: IdSchema, tagId: IdSchema })
  .superRefine(noReservedKeys)

export const ENTITY_BODY_SCHEMAS = {
  song: SongBodySchema,
  arrangement: ArrangementBodySchema,
  setlist: SetlistBodySchema,
  setlistEntry: SetlistEntryBodySchema,
  tag: TagBodySchema,
  songTag: SongTagBodySchema,
} as const satisfies Record<EntityType, z.ZodType>

export type EntityBody<T extends EntityType> = z.infer<(typeof ENTITY_BODY_SCHEMAS)[T]>

/** The UTF-8 byte limit of one stored body (the `entities.data` check). */
export const MAX_BODY_BYTES = 65_536
