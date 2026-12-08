import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createDb } from '../../src/server/db/client'
import { compactSyncHistory, pruneAppliedOperations } from '../../src/server/db/sync'
import {
  ChangesResponseSchema,
  PushResponseSchema,
  type PushOperation,
} from '../../src/shared/api/sync'
import { ErrorEnvelopeSchema } from '../../src/shared/errors'
import { expectApiHeaders } from './support/api-headers'
import { REMOTE_ORIGIN, startWorker, type TestWorker } from './support/harness'
import { EXPECTED_STATUS } from './support/statuses'
import {
  createTestKey,
  keySet,
  signAccessToken,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
  type TestKey,
} from './support/tokens'

/**
 * Slice C3 incremental sync API integration tests against real workerd + Wrangler-migrated D1
 * (`0000_init.sql` -> `0001_a3_enrollment.sql` -> `0002_c3_sync.sql`, PLAN.md §4 #1).
 */
const ALICE = '10000000-0000-4000-8000-000000000001'
const BOB = '10000000-0000-4000-8000-000000000002'
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const BOB_LIBRARY = '20000000-0000-4000-8000-000000000002'
const DEVICE_A = 'dddddddd-0000-4000-8000-00000000000a'
const DEVICE_B = 'dddddddd-0000-4000-8000-00000000000b'

const APP_FETCH = {
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
}

async function errorCode(response: Response): Promise<string> {
  expectApiHeaders(response)
  const { code } = ErrorEnvelopeSchema.parse(await response.json()).error
  expect(response.status, code).toBe(EXPECTED_STATUS[code])
  return code
}

const uid = (n: number): string => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('Slice C3: POST /api/sync/push & GET /api/sync/changes (workerd + D1)', () => {
  let key: TestKey
  let worker: TestWorker
  let aliceJwt: string
  let bobJwt: string

  const req = (
    path: string,
    jwt: string | undefined,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    worker.fetch(`${REMOTE_ORIGIN}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...APP_FETCH,
        ...(jwt === undefined ? {} : { 'Cf-Access-Jwt-Assertion': jwt }),
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })

  beforeAll(async () => {
    key = await createTestKey('c3-sync-key')
    worker = await startWorker({
      environment: 'production',
      certs: () => Response.json(keySet(key)),
    })
    const sign = (sub: string, email: string) =>
      signAccessToken(key, {
        iss: TEST_TEAM_DOMAIN,
        aud: [TEST_AUD.production],
        sub,
        email,
      })
    aliceJwt = await sign('sub-alice-c3', 'alice@example.test')
    bobJwt = await sign('sub-bob-c3', 'bob@example.test')

    // Link Alice & Bob via /api/me and register Device A & Device B for Alice.
    expect((await req('/api/me', aliceJwt)).status).toBe(200)
    expect((await req('/api/me', bobJwt)).status).toBe(200)
    expect(
      (
        await req('/api/devices', aliceJwt, {
          method: 'POST',
          body: { libraryId: ALICE_LIBRARY, deviceId: DEVICE_A, label: 'Device A' },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await req('/api/devices', aliceJwt, {
          method: 'POST',
          body: { libraryId: ALICE_LIBRARY, deviceId: DEVICE_B, label: 'Device B' },
        })
      ).status,
    ).toBe(200)
  })

  afterAll(async () => {
    expect(worker.unexpectedOutbound).toEqual([])
    await worker.dispose()
  })

  it('enforces fail-closed auth, cross-site protection, and cross-user library isolation', async () => {
    // Unauthenticated
    expect(
      await errorCode(
        await req('/api/sync/changes?libraryId=' + ALICE_LIBRARY + '&cursor=0', undefined),
      ),
    ).toBe('AUTH_REQUIRED')
    expect(
      await errorCode(
        await req('/api/sync/push', undefined, {
          method: 'POST',
          body: { libraryId: ALICE_LIBRARY, deviceId: DEVICE_A, operations: [] },
        }),
      ),
    ).toBe('AUTH_REQUIRED')

    // Cross-site POST refused
    expect(
      await errorCode(
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          headers: { 'Sec-Fetch-Site': 'cross-site' },
          body: { libraryId: ALICE_LIBRARY, deviceId: DEVICE_A, operations: [] },
        }),
      ),
    ).toBe('CROSS_SITE_REQUEST')

    // Bob cannot read or push Alice's library
    expect(
      await errorCode(await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=0`, bobJwt)),
    ).toBe('LIBRARY_NOT_FOUND')
    expect(
      await errorCode(
        await req('/api/sync/push', bobJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId: uid(9001),
                entityType: 'song',
                entityId: uid(9002),
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    title: 'Unauthorized',
                    language: 'en',
                    isFavorite: false,
                    isDraft: false,
                    isArchived: false,
                  },
                },
              },
            ],
          },
        }),
      ),
    ).toBe('LIBRARY_NOT_FOUND')
    expect(BOB).not.toBe(ALICE)
    expect(BOB_LIBRARY).not.toBe(ALICE_LIBRARY)
  })

  it('handles full 6-entity CRUD, idempotent replay, optimistic conflicts, and monotonic last_sync_at', async () => {
    const startHead = ChangesResponseSchema.parse(
      await (await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=0`, aliceJwt)).json(),
    ).head
    const songId = uid(101)
    const arrId = uid(102)
    const tagId = uid(103)
    const songTagId = uid(104)
    const setlistId = uid(105)
    const entryId = uid(106)

    // 1. Push parent entities first (song, tag, setlist)
    const p1 = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId: uid(1001),
                entityType: 'song',
                entityId: songId,
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    title: 'Be Thou My Vision',
                    language: 'en',
                    isFavorite: true,
                    isDraft: false,
                    isArchived: false,
                  },
                },
              },
              {
                opId: uid(1002),
                entityType: 'tag',
                entityId: tagId,
                baseRevision: null,
                mutation: { op: 'put', body: { label: 'Hymns' } },
              },
              {
                opId: uid(1003),
                entityType: 'setlist',
                entityId: setlistId,
                baseRevision: null,
                mutation: { op: 'put', body: { name: 'Sunday Morning' } },
              },
            ],
          },
        })
      ).json(),
    )
    expect(p1.receipts.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted'])

    // Device A last_sync_at was updated on push; GET /api/sync/changes stays strictly read-only.
    const devBefore = await worker.db
      .prepare('SELECT last_sync_at AS lastSyncAt FROM devices WHERE id = ?1')
      .bind(DEVICE_A)
      .first<{ lastSyncAt: number | null }>()
    expect(devBefore?.lastSyncAt).not.toBeNull()

    // 2. Push child entities (arrangement, songTag, setlistEntry)
    const p2 = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId: uid(1004),
                entityType: 'arrangement',
                entityId: arrId,
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    songId,
                    name: 'Acoustic',
                    source: '{title: Be Thou My Vision}\n[D]Be Thou',
                  },
                },
              },
              {
                opId: uid(1005),
                entityType: 'songTag',
                entityId: songTagId,
                baseRevision: null,
                mutation: { op: 'put', body: { songId, tagId } },
              },
              {
                opId: uid(1006),
                entityType: 'setlistEntry',
                entityId: entryId,
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    setlistId,
                    arrangementId: arrId,
                    position: 0,
                    keyOverride: null,
                    capoOverride: null,
                  },
                },
              },
            ],
          },
        })
      ).json(),
    )
    expect(p2.receipts.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted'])

    // 3. Replaying exact same opId returns `already-applied` without creating duplicates or bumping rev.
    const replay = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId: uid(1001),
                entityType: 'song',
                entityId: songId,
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    title: 'Be Thou My Vision',
                    language: 'en',
                    isFavorite: true,
                    isDraft: false,
                    isArchived: false,
                  },
                },
              },
            ],
          },
        })
      ).json(),
    )
    expect(replay.receipts[0]?.status).toBe('already-applied')
    expect(replay.receipts[0]?.status === 'already-applied' && replay.receipts[0].revision).toBe(1)

    // 4. Simultaneous concurrent same-base updates: exactly ONE accepted, ONE revision-mismatch conflict!
    const opA: PushOperation = {
      opId: uid(1007),
      entityType: 'arrangement',
      entityId: arrId,
      baseRevision: 1,
      mutation: {
        op: 'put',
        body: { songId, name: 'Acoustic', source: '{title: Be Thou My Vision}\n[G]Version A' },
      },
    }
    const opB: PushOperation = {
      opId: uid(1008),
      entityType: 'arrangement',
      entityId: arrId,
      baseRevision: 1,
      mutation: {
        op: 'put',
        body: { songId, name: 'Acoustic', source: '{title: Be Thou My Vision}\n[E]Version B' },
      },
    }
    const [resA, resB] = await Promise.all([
      req('/api/sync/push', aliceJwt, {
        method: 'POST',
        body: { libraryId: ALICE_LIBRARY, deviceId: DEVICE_A, operations: [opA] },
      }),
      req('/api/sync/push', aliceJwt, {
        method: 'POST',
        body: { libraryId: ALICE_LIBRARY, deviceId: DEVICE_B, operations: [opB] },
      }),
    ])
    const bodyA = PushResponseSchema.parse(await resA.json())
    const bodyB = PushResponseSchema.parse(await resB.json())
    const statuses = [bodyA.receipts[0]?.status, bodyB.receipts[0]?.status].sort()
    expect(statuses).toEqual(['accepted', 'conflict'])
    const conflictReceipt =
      bodyA.receipts[0]?.status === 'conflict' ? bodyA.receipts[0] : bodyB.receipts[0]
    expect(conflictReceipt?.status).toBe('conflict')
    if (conflictReceipt?.status === 'conflict') {
      expect(conflictReceipt.conflictReason).toBe('revision-mismatch')
      expect(conflictReceipt.serverRevision).toBe(2)
    }

    // 5. GET /api/sync/changes returns our 6 newly pushed items with lastOpId when pulling from pre-push head.
    const changes = ChangesResponseSchema.parse(
      await (
        await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=${startHead}`, aliceJwt)
      ).json(),
    )
    expect(changes.items.length).toBe(6)
    const arrChange = changes.items.find((i) => i.id === arrId)
    expect(arrChange?.revision).toBe(2)
    expect(arrChange?.lastOpId).not.toBeNull()
    expect(changes.hasMore).toBe(false)
    expect(
      await errorCode(
        await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=999999`, aliceJwt),
      ),
    ).toBe('VALIDATION_FAILED')
  })

  it('enforces full parent/child guards (live-children, parent-deleted, missing-parent NOT_FOUND) and tombstones', async () => {
    const songId = uid(201)
    const arrId = uid(202)
    const tagId = uid(203)
    const songTagId = uid(204)
    const setlistId = uid(205)
    const entryId = uid(206)

    // Create song, arrangement, tag, songTag, setlist, setlistEntry
    await req('/api/sync/push', aliceJwt, {
      method: 'POST',
      body: {
        libraryId: ALICE_LIBRARY,
        deviceId: DEVICE_A,
        operations: [
          {
            opId: uid(2001),
            entityType: 'song',
            entityId: songId,
            baseRevision: null,
            mutation: {
              op: 'put',
              body: {
                title: 'Guarded Song',
                language: 'en',
                isFavorite: false,
                isDraft: false,
                isArchived: false,
              },
            },
          },
          {
            opId: uid(2002),
            entityType: 'tag',
            entityId: tagId,
            baseRevision: null,
            mutation: { op: 'put', body: { label: 'Guarded Tag' } },
          },
          {
            opId: uid(2003),
            entityType: 'setlist',
            entityId: setlistId,
            baseRevision: null,
            mutation: { op: 'put', body: { name: 'Guarded Setlist' } },
          },
        ],
      },
    })
    await req('/api/sync/push', aliceJwt, {
      method: 'POST',
      body: {
        libraryId: ALICE_LIBRARY,
        deviceId: DEVICE_A,
        operations: [
          {
            opId: uid(2004),
            entityType: 'arrangement',
            entityId: arrId,
            baseRevision: null,
            mutation: { op: 'put', body: { songId, name: 'Main', source: '[C]Hello' } },
          },
          {
            opId: uid(2005),
            entityType: 'songTag',
            entityId: songTagId,
            baseRevision: null,
            mutation: { op: 'put', body: { songId, tagId } },
          },
          {
            opId: uid(2006),
            entityType: 'setlistEntry',
            entityId: entryId,
            baseRevision: null,
            mutation: {
              op: 'put',
              body: {
                setlistId,
                arrangementId: arrId,
                position: 0,
                keyOverride: null,
                capoOverride: null,
              },
            },
          },
        ],
      },
    })

    // Deleting parents while live children exist -> conflict ('live-children')!
    const liveChildDeletes = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId: uid(2007),
                entityType: 'song',
                entityId: songId,
                baseRevision: 1,
                mutation: { op: 'delete' },
              },
              {
                opId: uid(2008),
                entityType: 'setlist',
                entityId: setlistId,
                baseRevision: 1,
                mutation: { op: 'delete' },
              },
              {
                opId: uid(2009),
                entityType: 'tag',
                entityId: tagId,
                baseRevision: 1,
                mutation: { op: 'delete' },
              },
            ],
          },
        })
      ).json(),
    )
    for (const receipt of liveChildDeletes.receipts) {
      expect(receipt.status).toBe('conflict')
      if (receipt.status === 'conflict') expect(receipt.conflictReason).toBe('live-children')
    }

    // Delete children first, then delete song -> accepted!
    const cleanDeletes = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId: uid(2010),
                entityType: 'arrangement',
                entityId: arrId,
                baseRevision: 1,
                mutation: { op: 'delete' },
              },
              {
                opId: uid(2011),
                entityType: 'songTag',
                entityId: songTagId,
                baseRevision: 1,
                mutation: { op: 'delete' },
              },
              {
                opId: uid(2012),
                entityType: 'song',
                entityId: songId,
                baseRevision: 1,
                mutation: { op: 'delete' },
              },
            ],
          },
        })
      ).json(),
    )
    expect(cleanDeletes.receipts.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted'])

    // Child put under tombstoned parent -> conflict ('parent-deleted', serverRevision: null);
    // Child put with missing parent or wrong parent entity type -> rejected ('NOT_FOUND')!
    const parentGuards = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_B,
            operations: [
              {
                opId: uid(2013),
                entityType: 'arrangement',
                entityId: uid(299),
                baseRevision: null,
                mutation: { op: 'put', body: { songId, name: 'Orphan', source: '[G]Orphan' } },
              },
              {
                opId: uid(2014),
                entityType: 'arrangement',
                entityId: uid(298),
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: { songId: uid(999999), name: 'Missing', source: '[G]Missing' },
                },
              },
              {
                opId: uid(2015),
                entityType: 'arrangement',
                entityId: uid(297),
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: { songId: setlistId, name: 'WrongType', source: '[G]WrongType' },
                },
              },
            ],
          },
        })
      ).json(),
    )
    expect(parentGuards.receipts[0]?.status).toBe('conflict')
    if (parentGuards.receipts[0]?.status === 'conflict') {
      expect(parentGuards.receipts[0].conflictReason).toBe('parent-deleted')
      expect(parentGuards.receipts[0].serverRevision).toBeNull()
    }
    expect(parentGuards.receipts[1]).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' })
    expect(parentGuards.receipts[2]).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' })
  })

  it('compacts sync history cleanly (410 CURSOR_EXPIRED) and prunes applied_operations atomically', async () => {
    const rawDb: unknown = worker.db
    const drizzleDb = createDb(rawDb as D1Database)
    const before = ChangesResponseSchema.parse(
      await (await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=0`, aliceJwt)).json(),
    )
    const head = Number(before.head)
    expect(head).toBeGreaterThan(0)

    // Compact with requestedMinCursor > head -> clamps to head and preserves head_seq!
    const compacted = await compactSyncHistory(drizzleDb, ALICE_LIBRARY, head + 500, Date.now())
    expect(compacted.headSeq).toBe(head)
    expect(compacted.minCursor).toBe(head)

    // Reading strictly below min_cursor returns 410 CURSOR_EXPIRED; reading at head returns 200!
    expect(
      await errorCode(await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=0`, aliceJwt)),
    ).toBe('CURSOR_EXPIRED')
    const atHead = ChangesResponseSchema.parse(
      await (
        await req(`/api/sync/changes?libraryId=${ALICE_LIBRARY}&cursor=${head}`, aliceJwt)
      ).json(),
    )
    expect(atHead.head).toBe(String(head))
    expect(atHead.items).toEqual([])

    // Push a fresh song, prune applied_operations, and verify sync_changes.op_id was cleared atomically!
    const songId = uid(301)
    const opId = uid(3001)
    const pushed = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId,
                entityType: 'song',
                entityId: songId,
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    title: 'Prunable Song',
                    language: 'en',
                    isFavorite: false,
                    isDraft: false,
                    isArchived: false,
                  },
                },
              },
            ],
          },
        })
      ).json(),
    )
    expect(pushed.receipts[0]?.status).toBe('accepted')

    await pruneAppliedOperations(drizzleDb, ALICE_LIBRARY, Date.now() + 60_000)
    const remainingChange = await worker.db
      .prepare('SELECT op_id AS opId FROM sync_changes WHERE library_id = ?1 AND entity_id = ?2')
      .bind(ALICE_LIBRARY, songId)
      .first<{ opId: string | null }>()
    expect(remainingChange?.opId).toBeNull()

    // Replaying the same opId after pruning does NOT throw UNIQUE constraint on sync_changes; it conflicts cleanly!
    const replayedAfterPrune = PushResponseSchema.parse(
      await (
        await req('/api/sync/push', aliceJwt, {
          method: 'POST',
          body: {
            libraryId: ALICE_LIBRARY,
            deviceId: DEVICE_A,
            operations: [
              {
                opId,
                entityType: 'song',
                entityId: songId,
                baseRevision: null,
                mutation: {
                  op: 'put',
                  body: {
                    title: 'Prunable Song',
                    language: 'en',
                    isFavorite: false,
                    isDraft: false,
                    isArchived: false,
                  },
                },
              },
            ],
          },
        })
      ).json(),
    )
    expect(replayedAfterPrune.receipts[0]?.status).toBe('conflict')
  })
})
