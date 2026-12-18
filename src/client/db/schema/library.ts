import type { SchemaVersion } from './types'

/**
 * One database per library, `alabaster-library-<libraryId>` (PLAN.md §5.1).
 * Declared and migration-tested in A1; runtime opening and creation belong to A3.
 *
 * Every synced entity, including song–tag links, has its own stable UUID `id`.
 * IDs are the only unique keys, so offline edits on two devices cannot collide.
 */
export const LIBRARY_SCHEMA: readonly SchemaVersion[] = [
  {
    version: 1,
    stores: {
      songs: 'id, updatedAt, titleSort, isFavorite, isDraft, isArchived, language',
      arrangements: 'id, songId, updatedAt',
      setlists: 'id, updatedAt',
      setlistEntries: 'id, setlistId, [setlistId+position], arrangementId',
      tags: 'id, normalizedLabel',
      songTags: 'id, [songId+tagId], tagId',
      preferences: 'key',
      outbox: '++seq, &opId, [entityType+entityId], status',
      conflicts: 'id, [entityType+entityId], status',
      meta: 'key',
    },
  },
]

/** Selected only by the separate fresh build. A populated v1 origin is not an upgrade path. */
export const FRESH_LIBRARY_SCHEMA: readonly SchemaVersion[] = [
  ...LIBRARY_SCHEMA,
  {
    version: 2,
    stores: {
      ...LIBRARY_SCHEMA[0]?.stores,
      commands: '++ordinal, &opId, *keys, status',
      intents: 'id, *keys, *predecessors, tagSeq, *acceptedSeq, *acceptedVersions',
      alternatives: 'id, entityId, reason, version.body.songId, prior.body.songId',
      shadow: 'id, &seq, *parents',
      staged: 'seq, entityId, opId',
      pins: 'id, *keys',
      archiveEvidence: 'id, group',
    },
    upgrade() {
      throw new Error('Existing library cannot enter a fresh installation')
    },
  },
]
