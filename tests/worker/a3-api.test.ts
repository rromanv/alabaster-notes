import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DeviceResponseSchema } from '../../src/shared/api/devices'
import { MeResponseSchema } from '../../src/shared/api/me'
import {
  SnapshotPageSchema,
  type SnapshotItem,
  type SnapshotPage,
} from '../../src/shared/api/snapshot'
import { ENTITY_BODY_SCHEMAS, ENTITY_TYPES } from '../../src/shared/entities'
import { ErrorEnvelopeSchema } from '../../src/shared/errors'
import { expectApiHeaders } from './support/api-headers'
import { identityCount, REMOTE_ORIGIN, startWorker, type TestWorker } from './support/harness'
import { EXPECTED_STATUS } from './support/statuses'
import {
  createTestKey,
  keySet,
  signAccessToken,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
  type TestKey,
  type TokenOptions,
} from './support/tokens'

/**
 * A3 routes in workerd against a Wrangler-migrated D1 seeded with seed-local.sql and
 * seed-content.sql (A3 PLAN.md §9.2): devices D1–D7, snapshot S1–S10, `/api/me` navigations.
 */
const JUDY = '10000000-0000-4000-8000-000000000010'
const BOB = '10000000-0000-4000-8000-000000000002'
const JUDY_LIBRARY = '20000000-0000-4000-8000-000000000010'
const JUDY_DELETED_LIBRARY = '20000000-0000-4000-8000-000000000099'
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const BOB_LIBRARY = '20000000-0000-4000-8000-000000000002'
const IVAN_LIBRARY = '20000000-0000-4000-8000-000000000009'
const RANDOM_ID = 'ffffffff-0000-4000-8000-000000000000'
const DEVICE = 'dddddddd-0000-4000-8000-000000000001'

/** Live entities seeded for alice and for judy: 150 + 150 + 3 + 6 + 4 + 8. */
const SEEDED_TOTALS = {
  song: 150,
  arrangement: 150,
  setlist: 3,
  setlistEntry: 6,
  tag: 4,
  songTag: 8,
} as const

const APP_FETCH = {
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
}
const NAVIGATION = {
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
}

async function errorCode(response: Response): Promise<string> {
  expectApiHeaders(response)
  const { code } = ErrorEnvelopeSchema.parse(await response.json()).error
  expect(response.status, code).toBe(EXPECTED_STATUS[code])
  return code
}

const utf8 = (text: string) => new TextEncoder().encode(text).length

let current: TestKey

beforeAll(async () => {
  current = await createTestKey('current')
})

describe('A3 routes with production bindings', () => {
  const environment = 'production' as const
  const aud = TEST_AUD.production
  let worker: TestWorker

  beforeAll(async () => {
    worker = await startWorker({ environment, certs: () => Response.json(keySet(current)) })
    // Test-only links to the test Access issuer, so JWT requests can act as bob and ivan.
    for (const [user, name] of [
      [BOB, 'bob'],
      ['10000000-0000-4000-8000-000000000009', 'ivan'],
    ] as const) {
      await worker.db
        .prepare(
          'INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES (?, ?, ?, ?, ?, 0)',
        )
        .bind(crypto.randomUUID(), user, TEST_TEAM_DOMAIN, `${name}-sub`, `${name}@example.test`)
        .run()
    }
  })

  afterAll(async () => {
    expect(worker.unexpectedOutbound).toEqual([])
    await worker.dispose()
  })

  const forUser = (name: string, options: TokenOptions = {}) =>
    signAccessToken(current, {
      aud: [aud],
      email: `${name}@example.test`,
      sub: `${name}-sub`,
      ...options,
    })

  async function request(
    path: string,
    jwt: string | undefined,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) {
    return worker.fetch(`${REMOTE_ORIGIN}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(jwt === undefined ? {} : { 'Cf-Access-Jwt-Assertion': jwt }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    })
  }

  const postDevice = async (
    jwt: string | undefined,
    body: string,
    headers: Record<string, string> = {},
  ) =>
    request('/api/devices', jwt, {
      method: 'POST',
      body,
      headers: {
        ...APP_FETCH,
        Origin: REMOTE_ORIGIN,
        'Content-Type': 'application/json',
        ...headers,
      },
    })

  const deviceRows = async (userId: string) =>
    (
      await worker.db
        .prepare('SELECT id, label, created_at, updated_at FROM devices WHERE user_id = ?')
        .bind(userId)
        .all<{ id: string; label: string; created_at: number; updated_at: number }>()
    ).results

  describe('POST /api/devices', () => {
    it('D1 registers a device for the caller only', async () => {
      const response = await postDevice(
        await forUser('judy'),
        JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: DEVICE, label: 'iPhone' }),
      )
      expect(response.status).toBe(200)
      expectApiHeaders(response)
      const { device } = DeviceResponseSchema.parse(await response.json())
      expect(device).toMatchObject({ id: DEVICE, label: 'iPhone' })
      const rows = await deviceRows(JUDY)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.created_at).toBe(device.registeredAt)
    })

    it('D2 a repeat with the same label writes nothing', async () => {
      const before = await deviceRows(JUDY)
      const again = await postDevice(
        await forUser('judy'),
        JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: DEVICE, label: 'iPhone' }),
      )
      expect(again.status).toBe(200)
      expect(await deviceRows(JUDY)).toEqual(before)
    })

    it('D3 a new label updates the row', async () => {
      const response = await postDevice(
        await forUser('judy'),
        JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: DEVICE, label: 'iPad · Safari' }),
      )
      expect(response.status).toBe(200)
      expect((await deviceRows(JUDY)).map((row) => row.label)).toEqual(['iPad · Safari'])
    })

    it('D4 another user with the same device ID gets their own row', async () => {
      const response = await postDevice(
        await forUser('bob'),
        JSON.stringify({ libraryId: BOB_LIBRARY, deviceId: DEVICE, label: 'Mac' }),
      )
      expect(response.status).toBe(200)
      expect((await deviceRows(BOB)).map((row) => row.label)).toEqual(['Mac'])
      expect((await deviceRows(JUDY)).map((row) => row.label)).toEqual(['iPad · Safari'])
    })

    const fresh = () => crypto.randomUUID()
    it.each<[string, () => { body: string; headers?: Record<string, string> }]>([
      ['a wrong content type', () => ({ body: '{}', headers: { 'Content-Type': 'text/plain' } })],
      ['malformed JSON', () => ({ body: '{"deviceId":' })],
      [
        'an extra field',
        () => ({
          body: JSON.stringify({
            libraryId: JUDY_LIBRARY,
            deviceId: fresh(),
            label: 'x',
            y: 1,
          }),
        }),
      ],
      [
        'a bad UUID',
        () => ({
          body: JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: 'ABC', label: 'x' }),
        }),
      ],
      ['a missing library', () => ({ body: JSON.stringify({ deviceId: fresh(), label: 'x' }) })],
      [
        'a 61-character label',
        () => ({
          body: JSON.stringify({
            libraryId: JUDY_LIBRARY,
            deviceId: fresh(),
            label: 'x'.repeat(61),
          }),
        }),
      ],
      [
        'a control character',
        () => ({
          body: JSON.stringify({
            libraryId: JUDY_LIBRARY,
            deviceId: fresh(),
            label: 'a\u0007b',
          }),
        }),
      ],
      [
        'an empty label',
        () => ({
          body: JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: fresh(), label: '' }),
        }),
      ],
      [
        'a body over 2 KiB',
        () => ({
          body: JSON.stringify({
            libraryId: JUDY_LIBRARY,
            deviceId: fresh(),
            label: 'x',
            pad: 'p'.repeat(3000),
          }),
        }),
      ],
      [
        'a chunked body over 2 KiB (no Content-Length)',
        () => ({
          body: JSON.stringify({
            libraryId: JUDY_LIBRARY,
            deviceId: fresh(),
            label: 'x',
            pad: 'p'.repeat(3000),
          }),
          headers: { 'Transfer-Encoding': 'chunked' },
        }),
      ],
    ])('D5 %s → 400 and no row', async (_name, make) => {
      const before = (await deviceRows(JUDY)).length
      const { body, headers } = make()
      expect(await errorCode(await postDevice(await forUser('judy'), body, headers))).toBe(
        'VALIDATION_FAILED',
      )
      expect(await deviceRows(JUDY)).toHaveLength(before)
    })

    it.each([
      ['someone else’s library', ALICE_LIBRARY],
      ['a deleted library', JUDY_DELETED_LIBRARY],
      ['a library that does not exist', RANDOM_ID],
    ])('D8 %s → 404 LIBRARY_NOT_FOUND, checked before any write', async (_name, libraryId) => {
      const before = await deviceRows(JUDY)
      const response = await postDevice(
        await forUser('judy'),
        JSON.stringify({ libraryId, deviceId: fresh(), label: 'x' }),
      )
      expect(await errorCode(response)).toBe('LIBRARY_NOT_FOUND')
      expect(await deviceRows(JUDY)).toEqual(before)
    })

    it('D6 a cross-site POST → 403 CROSS_SITE_REQUEST', async () => {
      const response = await postDevice(
        await forUser('judy'),
        JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: fresh(), label: 'x' }),
        { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.test' },
      )
      expect(await errorCode(response)).toBe('CROSS_SITE_REQUEST')
    })

    it('D7 no JWT, a mock header, or an unlinked identity never registers', async () => {
      const body = JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: fresh(), label: 'x' })
      expect(await errorCode(await postDevice(undefined, body))).toBe('AUTH_REQUIRED')
      expect(
        await errorCode(await postDevice(undefined, body, { 'X-Test-Identity': 'alice' })),
      ).toBe('AUTH_REQUIRED')
      expect(await identityCount(worker.db, 'grace@example.test')).toBe(0)
      expect(await errorCode(await postDevice(await forUser('grace'), body))).toBe('ACCESS_DENIED')
      // B11: only GET /api/me may write the identity link.
      expect(await identityCount(worker.db, 'grace@example.test')).toBe(0)
    })
  })

  describe('GET /api/sync/snapshot', () => {
    const snapshot = async (jwt: string, query: string) =>
      request(`/api/sync/snapshot?${query}`, jwt, { headers: APP_FETCH })

    async function page(jwt: string, query: string): Promise<SnapshotPage> {
      const response = await snapshot(jwt, query)
      expect(response.status).toBe(200)
      expectApiHeaders(response)
      return SnapshotPageSchema.parse(await response.json())
    }

    /** Every page of a library, and the raw byte length of each response. */
    async function allPages(name: string, libraryId: string) {
      const jwt = await forUser(name)
      const pages: SnapshotPage[] = []
      const sizes: number[] = []
      let query = `libraryId=${libraryId}`
      for (let guard = 0; guard < 50; guard++) {
        const response = await snapshot(jwt, query)
        expect(response.status).toBe(200)
        const text = await response.text()
        sizes.push(utf8(text))
        const current = SnapshotPageSchema.parse(JSON.parse(text))
        pages.push(current)
        if (current.next === null) break
        query = `libraryId=${libraryId}&cursor=${current.cursor}&after=${current.next}`
      }
      return { pages, sizes, items: pages.flatMap((p) => p.items) }
    }

    it('S1 an empty library', async () => {
      const first = await page(await forUser('ivan'), `libraryId=${IVAN_LIBRARY}`)
      expect(first).toEqual({
        libraryId: IVAN_LIBRARY,
        cursor: '0',
        totals: Object.fromEntries(ENTITY_TYPES.map((type) => [type, 0])),
        items: [],
        next: null,
      })
    })

    it('S2, S3 pages a library to completion, at most 100 items a page: every live entity once, ascending, valid bodies', async () => {
      const { pages, items } = await allPages('judy', JUDY_LIBRARY)
      expect(pages[0]?.items).toHaveLength(100)
      expect(pages.every((p) => p.items.length <= 100)).toBe(true)
      expect(pages[0]?.totals).toEqual(SEEDED_TOTALS)
      expect(pages.slice(1).every((p) => p.totals === null)).toBe(true)
      expect(new Set(pages.map((p) => p.cursor)).size).toBe(1)
      const ids = items.map((item) => item.id)
      expect(ids).toEqual([...ids].sort())
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids.length).toBe(Object.values(SEEDED_TOTALS).reduce((a, b) => a + b, 0))
      // Tombstoned songs (c… IDs) never appear.
      expect(ids.some((id) => id.startsWith('c'))).toBe(false)
      const byType = (type: SnapshotItem['type']) => items.filter((i) => i.type === type).length
      for (const type of ENTITY_TYPES) expect(byType(type), type).toBe(SEEDED_TOTALS[type])
      for (const item of items) {
        const parsed = ENTITY_BODY_SCHEMAS[item.type].safeParse(JSON.parse(item.data))
        expect(parsed.success, `${item.type} ${item.id}`).toBe(true)
      }
      const spanish = items.find((item) => item.id === '5000000a-0000-4000-8000-000000000003')
      expect(JSON.parse(spanish?.data ?? '{}')).toMatchObject({ title: 'Canción de Ñandú 3' })
    })

    it('S4, S6 pages large bodies by the 256 KiB UTF-8 byte budget, each under 600 KiB on the wire', async () => {
      const { pages, items, sizes } = await allPages('bob', BOB_LIBRARY)
      expect(items).toHaveLength(12)
      const bytes = (list: readonly SnapshotItem[]) =>
        list.reduce((sum, i) => sum + utf8(i.data), 0)
      for (const current of pages) {
        expect(current.items.length).toBeGreaterThanOrEqual(1)
        expect(current.items.length === 1 || bytes(current.items) <= 262_144).toBe(true)
      }
      // ~58.9 KB per body: 4 fit in 256 KiB of bytes; 7 would fit if characters were counted.
      expect(pages.map((p) => p.items.length)).toEqual([4, 4, 4])
      const first = items[0]
      expect(first !== undefined && first.data.length * 1.5 < utf8(first.data)).toBe(true)
      expect(Math.max(...sizes)).toBeLessThan(600 * 1024)
    })

    it('S8 a cursor beyond the head → 400', async () => {
      const jwt = await forUser('judy')
      const first = await page(jwt, `libraryId=${JUDY_LIBRARY}`)
      const forged = String(Number(first.cursor) + 1)
      const response = await snapshot(
        jwt,
        `libraryId=${JUDY_LIBRARY}&cursor=${forged}&after=${first.next ?? RANDOM_ID}`,
      )
      expect(await errorCode(response)).toBe('VALIDATION_FAILED')
    })

    it.each([
      ['a malformed libraryId', 'libraryId=nope'],
      ['no libraryId', ''],
      ['a leading-zero cursor', `libraryId=${JUDY_LIBRARY}&cursor=01&after=${RANDOM_ID}`],
      ['a negative cursor', `libraryId=${JUDY_LIBRARY}&cursor=-1&after=${RANDOM_ID}`],
      ['an unsafe cursor', `libraryId=${JUDY_LIBRARY}&cursor=9999999999999999&after=${RANDOM_ID}`],
      ['a cursor without after', `libraryId=${JUDY_LIBRARY}&cursor=0`],
      ['after without a cursor', `libraryId=${JUDY_LIBRARY}&after=${RANDOM_ID}`],
      ['a malformed after', `libraryId=${JUDY_LIBRARY}&cursor=0&after=xyz`],
      ['an extra parameter', `libraryId=${JUDY_LIBRARY}&limit=5`],
      ['a repeated parameter', `libraryId=${JUDY_LIBRARY}&libraryId=${JUDY_LIBRARY}`],
    ])('S9 %s → 400', async (_name, query) => {
      expect(await errorCode(await snapshot(await forUser('judy'), query))).toBe(
        'VALIDATION_FAILED',
      )
    })

    it.each([
      ['someone else’s library', ALICE_LIBRARY],
      ['a random ID', RANDOM_ID],
      ['a deleted library', JUDY_DELETED_LIBRARY],
    ])('S10 %s → 404 LIBRARY_NOT_FOUND', async (_name, libraryId) => {
      const response = await snapshot(await forUser('judy'), `libraryId=${libraryId}`)
      expect(await errorCode(response)).toBe('LIBRARY_NOT_FOUND')
    })

    it('never trusts identity headers', async () => {
      const response = await request(`/api/sync/snapshot?libraryId=${ALICE_LIBRARY}`, undefined, {
        headers: { 'X-Test-Identity': 'alice' },
      })
      expect(await errorCode(response)).toBe('AUTH_REQUIRED')
    })

    // Last: it moves judy's change-log head.
    it('S7 a change committed between pages → 410 SNAPSHOT_EXPIRED', async () => {
      const jwt = await forUser('judy')
      const first = await page(jwt, `libraryId=${JUDY_LIBRARY}`)
      await worker.db
        .prepare(
          "INSERT INTO sync_changes (library_id, entity_type, entity_id, revision, change_type, created_at) VALUES (?, 'song', ?, 2, 'upsert', 0)",
        )
        .bind(JUDY_LIBRARY, crypto.randomUUID())
        .run()
      const response = await snapshot(
        jwt,
        `libraryId=${JUDY_LIBRARY}&cursor=${first.cursor}&after=${first.next ?? RANDOM_ID}`,
      )
      expect(await errorCode(response)).toBe('SNAPSHOT_EXPIRED')
    })
  })

  describe('GET /api/me navigations return to the app (A3 PLAN.md §3.4, §15 C2)', () => {
    it('success → 303 /library; fetch → JSON', async () => {
      const jwt = await forUser('judy')
      const navigation = await request('/api/me', jwt, { headers: NAVIGATION })
      expect(navigation.status).toBe(303)
      expect(navigation.headers.get('Location')).toBe('/library')
      expect(navigation.headers.get('Cache-Control')).toBe('no-store')
      const fetched = await request('/api/me', jwt, { headers: APP_FETCH })
      expect(fetched.status).toBe(200)
      expect(MeResponseSchema.parse(await fetched.json()).user.id).toBe(JUDY)
    })

    it.each<[string, () => Promise<string | undefined>]>([
      ['an unprovisioned identity (403)', () => forUser('nobody')],
      ['no token (401)', () => Promise.resolve(undefined)],
    ])('%s → 303 on navigation, JSON on fetch', async (_name, make) => {
      const jwt = await make()
      const navigation = await request('/api/me', jwt, { headers: NAVIGATION })
      expect(navigation.status).toBe(303)
      expect(navigation.headers.get('Location')).toBe('/library')
      const fetched = await request('/api/me', jwt, { headers: APP_FETCH })
      expect(fetched.status).toBeGreaterThanOrEqual(400)
      expectApiHeaders(fetched)
    })

    it('a mismatched Origin keeps JSON', async () => {
      const response = await request('/api/me', await forUser('nobody'), {
        headers: { ...NAVIGATION, Origin: 'https://evil.test' },
      })
      expect(await errorCode(response)).toBe('ACCESS_DENIED')
    })

    it('other routes never redirect', async () => {
      const response = await request(`/api/libraries/${JUDY_LIBRARY}`, undefined, {
        headers: NAVIGATION,
      })
      expect(await errorCode(response)).toBe('AUTH_REQUIRED')
    })
  })
})

describe('A3 routes preview binding parity', () => {
  let worker: TestWorker

  beforeAll(async () => {
    worker = await startWorker({
      environment: 'preview',
      certs: () => Response.json(keySet(current)),
    })
  })

  afterAll(async () => {
    expect(worker.unexpectedOutbound).toEqual([])
    await worker.dispose()
  })

  it('accepts preview audience on devices, snapshot, and /api/me navigation, and rejects production audience', async () => {
    const previewJwt = await signAccessToken(current, {
      aud: [TEST_AUD.preview],
      email: 'judy@example.test',
      sub: 'judy-sub',
    })
    const prodJwt = await signAccessToken(current, {
      aud: [TEST_AUD.production],
      email: 'judy@example.test',
      sub: 'judy-sub',
    })
    const nav = await worker.fetch(`${REMOTE_ORIGIN}/api/me`, {
      headers: { 'Cf-Access-Jwt-Assertion': previewJwt, ...NAVIGATION },
    })
    expect(nav.status).toBe(303)
    expect(nav.headers.get('Location')).toBe('/library')

    const device = await worker.fetch(`${REMOTE_ORIGIN}/api/devices`, {
      method: 'POST',
      headers: {
        'Cf-Access-Jwt-Assertion': previewJwt,
        ...APP_FETCH,
        Origin: REMOTE_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ libraryId: JUDY_LIBRARY, deviceId: DEVICE, label: 'Preview iPad' }),
    })
    expect(device.status).toBe(200)
    expect(DeviceResponseSchema.parse(await device.json()).device.label).toBe('Preview iPad')

    const snap = await worker.fetch(
      `${REMOTE_ORIGIN}/api/sync/snapshot?libraryId=${JUDY_LIBRARY}`,
      {
        headers: { 'Cf-Access-Jwt-Assertion': previewJwt },
      },
    )
    expect(snap.status).toBe(200)
    expect(SnapshotPageSchema.parse(await snap.json()).items.length).toBeGreaterThan(0)

    const crossAud = await worker.fetch(
      `${REMOTE_ORIGIN}/api/sync/snapshot?libraryId=${JUDY_LIBRARY}`,
      { headers: { 'Cf-Access-Jwt-Assertion': prodJwt } },
    )
    expect(await errorCode(crossAud)).toBe('AUTH_REQUIRED')
  })
})

describe('GET /api/me navigations during outages and misconfiguration', () => {
  it('an Access key outage (503) and missing Access settings (500) → 303 on navigation, JSON on fetch', async () => {
    const cases: [Record<string, string>, () => Response, number][] = [
      [{}, () => new Response('down', { status: 503 }), 503],
      [{ ACCESS_AUD: '' }, () => new Response('unused'), 500],
    ]
    const workers = await Promise.all(
      cases.map(([vars, certs]) => startWorker({ environment: 'production', vars, certs })),
    )
    try {
      const jwt = await signAccessToken(current, { aud: [TEST_AUD.production] })
      const headers = { 'Cf-Access-Jwt-Assertion': jwt }
      for (const [index, w] of workers.entries()) {
        const expectedStatus = cases[index]?.[2]
        const navigation = await w.fetch(`${REMOTE_ORIGIN}/api/me`, {
          headers: { ...headers, ...NAVIGATION },
        })
        expect(navigation.status).toBe(303)
        expect(navigation.headers.get('Location')).toBe('/library')
        const fetched = await w.fetch(`${REMOTE_ORIGIN}/api/me`, {
          headers: { ...headers, ...APP_FETCH },
        })
        expect(fetched.status).toBe(expectedStatus)
        expectApiHeaders(fetched)
      }
    } finally {
      await Promise.all(workers.map((w) => w.dispose()))
    }
  })
})
