import { describe, expect, it } from 'vitest'

import { DeviceRegisterRequestSchema } from '../../../src/shared/api/devices'
import {
  CursorSchema,
  SnapshotPageSchema,
  SnapshotQuerySchema,
} from '../../../src/shared/api/snapshot'
import { ENTITY_BODY_SCHEMAS, RESERVED_BODY_KEYS } from '../../../src/shared/entities'

const ID = '50000000-0000-4000-8000-000000000001'

describe('shared A3 schemas (A3 PLAN.md §3, §4.4)', () => {
  it.each([
    ['0', true],
    ['42', true],
    ['9007199254740991', true],
    ['9999999999999999', false],
    ['01', false],
    ['-1', false],
    ['1.0', false],
    ['12345678901234567', false],
    ['', false],
  ])('cursor %j valid: %s', (value, ok) => {
    expect(CursorSchema.safeParse(value).success).toBe(ok)
  })

  it('snapshot query: cursor and after both or neither, nothing else', () => {
    expect(SnapshotQuerySchema.safeParse({ libraryId: ID }).success).toBe(true)
    expect(SnapshotQuerySchema.safeParse({ libraryId: ID, cursor: '1', after: ID }).success).toBe(
      true,
    )
    expect(SnapshotQuerySchema.safeParse({ libraryId: ID, cursor: '1' }).success).toBe(false)
    expect(SnapshotQuerySchema.safeParse({ libraryId: ID, after: ID }).success).toBe(false)
    expect(SnapshotQuerySchema.safeParse({ libraryId: ID, limit: '5' }).success).toBe(false)
  })

  it('a page has at most 100 items and only known fields', () => {
    const item = { type: 'tag', id: ID, revision: 1, updatedAt: 0, data: '{"label":"x"}' }
    const page = { libraryId: ID, cursor: '1', totals: null, items: [item], next: null }
    expect(SnapshotPageSchema.safeParse(page).success).toBe(true)
    expect(SnapshotPageSchema.safeParse({ ...page, extra: 1 }).success).toBe(false)
    expect(
      SnapshotPageSchema.safeParse({ ...page, items: Array.from({ length: 101 }, () => item) })
        .success,
    ).toBe(false)
  })

  it('a body keeps fields this build does not know, and its text byte for byte', () => {
    const body = {
      title: 'Canción de Ñandú — 🎸',
      language: 'es',
      isFavorite: true,
      isDraft: false,
      isArchived: false,
      author: 'Added in B2',
    }
    expect(ENTITY_BODY_SCHEMAS.song.parse(body)).toEqual(body)
  })

  it.each(RESERVED_BODY_KEYS)('a body may not carry the envelope key %s', (key) => {
    expect(ENTITY_BODY_SCHEMAS.tag.safeParse({ label: 'x', [key]: 1 }).success).toBe(false)
  })

  it.each([
    [
      'song without a title',
      'song',
      { language: null, isFavorite: false, isDraft: false, isArchived: false },
    ],
    [
      'setlistEntry with capo 12',
      'setlistEntry',
      { setlistId: ID, position: 0, arrangementId: ID, keyOverride: null, capoOverride: 12 },
    ],
    ['songTag with a bad ID', 'songTag', { songId: 'x', tagId: ID }],
  ] as const)('rejects a %s', (_name, type, body) => {
    expect(ENTITY_BODY_SCHEMAS[type].safeParse(body).success).toBe(false)
  })

  it('device labels: 1–60 characters, no control characters, no extra fields', () => {
    const ok = { libraryId: ID, deviceId: ID, label: 'iPad · Safari' }
    expect(DeviceRegisterRequestSchema.safeParse(ok).success).toBe(true)
    expect(DeviceRegisterRequestSchema.safeParse({ ...ok, label: 'x'.repeat(61) }).success).toBe(
      false,
    )
    expect(DeviceRegisterRequestSchema.safeParse({ ...ok, label: 'a\nb' }).success).toBe(false)
    expect(DeviceRegisterRequestSchema.safeParse({ ...ok, userId: ID }).success).toBe(false)
    expect(DeviceRegisterRequestSchema.safeParse({ deviceId: ID, label: 'x' }).success).toBe(false)
  })
})
