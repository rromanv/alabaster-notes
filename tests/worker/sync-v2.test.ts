import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { V2PageSchema, V2ResponseSchema, type V2Command } from '../../src/shared/api/sync-v2'
import { expectApiHeaders } from './support/api-headers'
import { REMOTE_ORIGIN, startWorker, type TestWorker } from './support/harness'
import {
  createTestKey,
  keySet,
  signAccessToken,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
} from './support/tokens'

const libraryId = '20000000-0000-4000-8000-000000000002'
const deviceId = crypto.randomUUID()
const epoch = crypto.randomUUID()
const scope = { libraryId, deviceId, epoch }
const command = (members: V2Command['members'], guards: V2Command['guards'] = []): V2Command => ({
  opId: crypto.randomUUID(),
  kind: members.length ? 'change' : 'check',
  members,
  guards,
})
const put = (id: string, label: string, base: number | null = null) =>
  command([{ op: 'put', id, type: 'tag', base, body: { label } }])

describe('FS1 v2 / synthetic migrated D1', () => {
  let worker: TestWorker
  let token: string
  const post = async (path: string, body: unknown) => {
    const response = await worker.fetch(`${REMOTE_ORIGIN}/api/${path}`, {
      method: 'POST',
      headers: {
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        'Content-Type': 'application/json',
        'Cf-Access-Jwt-Assertion': token,
      },
      body: JSON.stringify(body),
    })
    expectApiHeaders(response)
    return response
  }
  const push = async (...commands: V2Command[]) => {
    const response = await post('sync/v2/push', { ...scope, commands })
    expect(response.status).toBe(200)
    return V2ResponseSchema.parse(await response.json()).receipts
  }
  const state = async () =>
    worker.db.prepare('SELECT * FROM sync_v2_heads WHERE library_id=?').bind(libraryId).first()
  beforeAll(async () => {
    const key = await createTestKey('v2-test')
    worker = await startWorker({
      environment: 'production',
      fresh: true,
      certs: () => Response.json(keySet(key)),
    })
    token = await signAccessToken(key, {
      iss: TEST_TEAM_DOMAIN,
      aud: [TEST_AUD.production],
      sub: 'v2-local',
      email: 'bob@example.test',
    })
    const me = await worker.fetch(`${REMOTE_ORIGIN}/api/me`, {
      headers: {
        'Cf-Access-Jwt-Assertion': token,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
      },
    })
    expect(me.status).toBe(200)
    expect((await post('devices', { libraryId, deviceId, label: 'Synthetic A' })).status).toBe(200)
    const legacy = await worker.db.prepare('SELECT 1 FROM entities LIMIT 1').first()
    expect(legacy).toBeNull()
    const probe = put(crypto.randomUUID(), 'Box')
    expect((await post('sync/v2/push', { ...scope, commands: [probe] })).status).toBe(503)
    expect(await state()).toBeNull()
    await worker.db.batch([
      worker.db
        .prepare(
          "INSERT INTO sync_v2_control VALUES (?,?,'ready',?,50000,10000000,2500000,50000,1)",
        )
        .bind(libraryId, epoch, Date.now() + 600000),
      worker.db.prepare('INSERT INTO sync_v2_heads VALUES (?,0,0,0)').bind(libraryId),
    ])
  })
  afterAll(async () => {
    expect(worker.unexpectedOutbound).toEqual([])
    await worker.dispose()
  })

  it('denies retired reads and writes before interpreting even malformed selectors or bodies', async () => {
    const before = await state()
    for (const path of ['snapshot?libraryId=x&libraryId=y', 'changes?cursor=bad', 'push']) {
      const response = await worker.fetch(`${REMOTE_ORIGIN}/api/sync/${path}`, {
        method: path === 'push' ? 'POST' : 'GET',
        headers: { 'Cf-Access-Jwt-Assertion': token, 'Sec-Fetch-Site': 'same-origin' },
        ...(path === 'push' ? { body: 'not JSON' } : {}),
      })
      expectApiHeaders(response)
      expect(response.status).toBe(503)
      expect(response.headers.get('Retry-After')).toBe('30')
      expect(await response.json()).toEqual({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'The service is unavailable. Try again shortly.',
        },
      })
    }
    expect(
      (
        await post('sync/v2/push', {
          ...scope,
          deviceId: crypto.randomUUID(),
          commands: [put(crypto.randomUUID(), 'Box')],
        })
      ).status,
    ).toBe(503)
    expect(
      (
        await post('sync/v2/push', {
          ...scope,
          libraryId: '20000000-0000-4000-8000-000000000001',
          commands: [put(crypto.randomUUID(), 'Box')],
        })
      ).status,
    ).toBe(404)
    expect(await state()).toEqual(before)
  })

  it('replays immutable facts but never infers acceptance from identical contents', async () => {
    const id = crypto.randomUUID()
    const unbound = {
      opId: crypto.randomUUID(),
      kind: 'change',
      members: [{ type: 'tag', id, op: 'retain', base: null }],
      guards: [],
    }
    const initial = await state()
    for (const route of ['push', 'status']) {
      expect((await post(`sync/v2/${route}`, { ...scope, commands: [unbound] })).status).toBe(400)
    }
    expect(await state()).toEqual(initial)
    const first = put(id, 'Case\ud800')
    const [receipt] = await push(first)
    expect(receipt).toMatchObject({ status: 'accepted', members: [{ id, revision: 1, seq: 1 }] })
    const [conflict, independent] = await push(
      put(id, 'Case\ud800'),
      put(crypto.randomUUID(), 'Independent'),
    )
    expect(conflict).toMatchObject({ status: 'conflict', reason: 'REVISION' })
    expect(independent?.status).toBe('accepted')
    const before = await state()
    expect(await push(first)).toEqual([{ ...receipt, status: 'already-applied' }])
    expect(await push({ ...put(id, 'Different'), opId: first.opId })).toMatchObject([
      { reason: 'ID_REUSE', members: [] },
    ])
    expect(await state()).toEqual(before)
    const [retained] = await push(command([{ id, type: 'tag', base: 1, op: 'retain' }]))
    expect(retained?.members[0]).toMatchObject({
      revision: 2,
      editSeq: 1,
      updatedAt: receipt?.members[0]?.updatedAt,
    })
    const request = { ...scope, mode: 'full', after: 0, high: null, total: null }
    const result = V2PageSchema.parse(await (await post('sync/v2/page', request)).json())
    expect(result.items[0]?.body).toEqual({ label: 'Case\ud800' })
    expect(result.items[0]?.fact).toEqual(retained?.members[0])
    await push(put(id, 'Newer', 2))
    const pinned = await post('sync/v2/page', {
      ...request,
      high: result.high,
      total: result.total,
    })
    expect(V2PageSchema.parse(await pinned.json())).toEqual(result)
    const replay = { ...request, high: result.high, total: result.total }
    for (const forged of [
      { ...replay, total: result.total + 1 },
      { ...replay, after: result.high },
    ]) {
      expect((await post('sync/v2/page', forged)).status).toBe(410)
    }
  })

  it('checks the original change boundary and still permits a fragment inside a pinned command', async () => {
    const create = command(
      ['Shelf', 'Box'].map((label) => ({
        id: crypto.randomUUID(),
        type: 'tag',
        base: null,
        op: 'put',
        body: { label },
      })),
    )
    const [created] = await push(create)
    const high = created?.members[1]?.seq
    if (!high) throw new Error('Missing second change')
    const request = { ...scope, mode: 'changes', after: high - 1, high: null, total: null }
    expect((await post('sync/v2/page', request)).status).toBe(410)
    expect((await post('sync/v2/page', { ...request, high, total: 1 })).status).toBe(410)
    const pinned = await post('sync/v2/page', { ...request, high, total: 2 })
    expect(pinned.status).toBe(200)
    const page = V2PageSchema.parse(await pinned.json())
    expect(page.items.map((item) => item.fact)).toEqual([created.members[1]])
    expect(page.next).toBeNull()
    expect(page.total).toBe(2)
    expect((await post('sync/v2/page', { ...request, high, total: 0 })).status).toBe(410)
  })

  it.each([12, 25])(
    'settles an indivisible %i-key retain without exhausting the SQL budget',
    async (count) => {
      const ids = Array.from({ length: count }, () => crypto.randomUUID())
      const create = command(
        ids.map((id, index) => ({
          id,
          type: 'tag',
          op: 'put',
          base: null,
          body: { label: `Shelf ${count}-${index}` },
        })),
      )
      const [original] = await push(create)
      const retain = command(ids.map((id) => ({ id, type: 'tag', op: 'retain', base: 1 })))
      const [accepted] = await push(retain)
      expect(accepted?.status).toBe('accepted')
      expect(accepted?.members).toHaveLength(count)
      expect(accepted?.members.map(({ revision }) => revision)).toEqual(ids.map(() => 2))
      expect(accepted?.members.map(({ editSeq }) => editSeq)).toEqual(
        original?.members.map(({ editSeq }) => editSeq),
      )
      const after = await state()
      expect(await push(retain)).toEqual([{ ...accepted, status: 'already-applied' }])
      expect(await state()).toEqual(after)
    },
  )

  it('refuses over-budget pairs before either admission, then admits each intact', async () => {
    const make = (size: number) =>
      command(
        Array.from({ length: size }, (_, index) => ({
          id: crypto.randomUUID(),
          op: 'put',
          base: null,
          type: 'tag',
          body: { label: `Bin ${size}-${index}` },
        })),
      )
    const first = make(14)
    const second = make(11)
    const before = await state()
    expect((await post('sync/v2/push', { ...scope, commands: [first, second] })).status).toBe(400)
    expect(await state()).toEqual(before)
    const [one] = await push(first)
    const [two] = await push(second)
    expect(one?.members).toHaveLength(14)
    expect(two?.members).toHaveLength(11)
    const combined = [...first.members, ...second.members].map(({ id }) => ({
      id,
      op: 'retain' as const,
      base: 1,
      type: 'tag' as const,
    }))
    const legal = [command(combined.slice(0, 12)), command(combined.slice(12))]
    expect((await push(...legal)).map((row) => row.status)).toEqual(['accepted', 'accepted'])
    const after = await state()
    expect((await push(...legal)).map((row) => row.status)).toEqual([
      'already-applied',
      'already-applied',
    ])
    expect(await state()).toEqual(after)
  })

  it('recovers a lost prefix without admitting the suffix after expiry', async () => {
    const first = put(crypto.randomUUID(), 'First')
    const second = put(crypto.randomUUID(), 'Second')
    const pair = { ...scope, commands: [first, second] }
    const grant = (writes: number, expiry: number) =>
      worker.db
        .prepare('UPDATE sync_v2_control SET writes_left=?,expires_at=? WHERE library_id=?')
        .bind(writes, expiry, libraryId)
        .run()
    const recorded = async () =>
      (
        await worker.db
          .prepare('SELECT op_id FROM sync_v2_ledger WHERE library_id=? AND op_id IN (?,?)')
          .bind(libraryId, first.opId, second.opId)
          .all<{ op_id: string }>()
      ).results.map((row) => row.op_id)
    await grant(14, Date.now() + 600000)
    expect((await post('sync/v2/push', pair)).status).toBe(503)
    expect(await recorded()).toEqual([first.opId])
    const prefix = await state()
    await grant(0, 1)
    expect((await post('sync/v2/push', pair)).status).toBe(503)
    expect(await state()).toEqual(prefix)
    const status = await post('sync/v2/status', pair)
    expect(status.status).toBe(200)
    expect(await status.json()).toMatchObject({
      ...scope,
      outcomes: [{ opId: first.opId, status: 'already-applied' }, null],
    })
    expect((await push(first))[0]?.status).toBe('already-applied')
    const changed = { ...put(crypto.randomUUID(), 'Other'), opId: first.opId }
    const blocked = await post('sync/v2/status', { ...scope, commands: [changed] })
    expect(await blocked.json()).toMatchObject({
      outcomes: [{ reason: 'ID_REUSE', members: [], guards: [] }],
    })
    await worker.db
      .prepare("UPDATE sync_v2_control SET phase='paused' WHERE library_id=?")
      .bind(libraryId)
      .run()
    expect((await post('sync/v2/status', pair)).status).toBe(503)
    await worker.db
      .prepare("UPDATE sync_v2_control SET phase='ready' WHERE library_id=?")
      .bind(libraryId)
      .run()
    expect((await post('sync/v2/status', { ...pair, deviceId: crypto.randomUUID() })).status).toBe(
      503,
    )
    expect(await recorded()).toEqual([first.opId])
    await grant(10000, Date.now() + 600000)
    const settled = await push(first, second)
    expect(settled.map((row) => row.status)).toEqual(['already-applied', 'accepted'])
    const complete = await state()
    expect(await push(first, second)).toEqual(
      settled.map((row) => ({ ...row, status: 'already-applied' })),
    )
    expect(await state()).toEqual(complete)
    expect((await recorded()).sort()).toEqual([first.opId, second.opId].sort())
  })

  it('serializes opposing keepers, unlink and spelling races in both device orders', async () => {
    const other = crypto.randomUUID()
    expect(
      (await post('devices', { libraryId, deviceId: other, label: 'Synthetic B' })).status,
    ).toBe(200)
    const send = async (device: string, item: V2Command) => {
      const response = await post('sync/v2/push', { ...scope, deviceId: device, commands: [item] })
      expect(response.status).toBe(200)
      const result = V2ResponseSchema.parse(await response.json()).receipts[0]
      if (!result) throw new Error('Missing result')
      return result
    }
    for (const race of ['opposite', 'unlink', 'spelling'])
      for (const reverse of [false, true]) {
        const song = crypto.randomUUID()
        const left = crypto.randomUUID(),
          right = crypto.randomUUID()
        const linkLeft = crypto.randomUUID(),
          linkRight = crypto.randomUUID()
        const initial = command([
          {
            type: 'song',
            id: song,
            base: null,
            op: 'put',
            body: {
              title: 'Container',
              language: null,
              isArchived: false,
              isFavorite: false,
              isDraft: false,
            },
          },
          {
            type: 'tag',
            id: left,
            base: null,
            op: 'put',
            body: { label: `Left ${race} ${String(reverse)}` },
          },
          {
            type: 'tag',
            id: right,
            base: null,
            op: 'put',
            body: { label: `Right ${race} ${String(reverse)}` },
          },
          {
            type: 'songTag',
            id: linkLeft,
            base: null,
            op: 'put',
            body: { songId: song, tagId: left },
          },
          {
            type: 'songTag',
            id: linkRight,
            base: null,
            op: 'put',
            body: { songId: song, tagId: right },
          },
        ])
        expect((await send(deviceId, initial)).status).toBe('accepted')
        const parent = { type: 'song', id: song, base: 1 } as const
        const choose = (keep: string, retained: string, drop: string, removed: string) =>
          command(
            [
              { type: 'tag', id: keep, op: 'retain', base: 1 },
              { type: 'songTag', id: retained, op: 'retain', base: 1 },
              { type: 'songTag', id: removed, op: 'delete', base: 1 },
              { type: 'tag', id: drop, op: 'delete', base: 1 },
            ],
            [parent],
          )
        const first = choose(left, linkLeft, right, linkRight)
        const peer =
          race === 'opposite'
            ? choose(right, linkRight, left, linkLeft)
            : race === 'unlink'
              ? command(
                  [{ type: 'songTag', id: linkLeft, op: 'delete', base: 1 }],
                  [parent, { type: 'tag' as const, id: left, base: 1 }].sort((a, b) =>
                    a.id.localeCompare(b.id),
                  ),
                )
              : command(
                  [
                    {
                      type: 'tag',
                      id: left,
                      op: 'put',
                      base: 1,
                      body: { label: `LEFT ${race} ${String(reverse)}` },
                    },
                    { type: 'songTag', id: linkLeft, op: 'retain', base: 1 },
                  ],
                  [parent],
                )
        const winner = reverse ? peer : first,
          loser = reverse ? first : peer
        const winnerDevice = reverse ? other : deviceId,
          loserDevice = reverse ? deviceId : other
        const accepted = await send(winnerDevice, winner)
        expect(accepted.status).toBe('accepted')
        const after = await state()
        const rejected = await send(loserDevice, loser)
        expect(rejected).toMatchObject({ status: 'conflict', reason: 'REVISION' })
        expect((await state())?.head).toBe(after?.head)
        expect(await send(loserDevice, loser)).toEqual(rejected)
        expect(await send(winnerDevice, winner)).toEqual({ ...accepted, status: 'already-applied' })
        const expected = reverse && race !== 'spelling' ? linkRight : linkLeft
        const final = await send(
          deviceId,
          command(
            [],
            [{ type: 'songTag', id: expected, base: reverse && race === 'unlink' ? 1 : 2 }],
          ),
        )
        expect(final).toMatchObject({
          status: 'accepted',
          guards: [{ id: expected, state: 'live' }],
        })
      }
  })

  it('guards fresh copies against a tombstone and rejects stale removal after a protective retain', async () => {
    const id = crypto.randomUUID()
    const copyId = crypto.randomUUID()
    const original = put(id, 'Original')
    await push(original)
    const stale = command([{ op: 'delete', type: 'tag', id, base: 1 }])
    expect((await push(command([{ op: 'retain', type: 'tag', id, base: 1 }])))[0]?.status).toBe(
      'accepted',
    )
    expect((await push(stale))[0]).toMatchObject({
      status: 'conflict',
      reason: 'REVISION',
      members: [{ state: 'live', revision: 2 }],
    })
    const [removed] = await push(command([{ op: 'delete', type: 'tag', id, base: 2 }]))
    expect(removed?.members[0]).toMatchObject({ state: 'tombstone', revision: 3 })
    const guarded = command(put(copyId, 'Separate').members, [{ type: 'tag', id, base: 2 }])
    expect((await push(guarded))[0]).toMatchObject({
      status: 'conflict',
      members: [{ state: 'absent' }],
      guards: removed?.members,
    })
    const reviewed = command(guarded.members, [{ type: 'tag', id, base: 3 }])
    const [created] = await push(reviewed)
    expect(created).toMatchObject({
      status: 'accepted',
      members: [{ id: copyId, state: 'live', revision: 1 }],
      guards: removed?.members,
    })
    const after = await state()
    expect((await push(reviewed))[0]).toEqual({ ...created, status: 'already-applied' })
    expect(await state()).toEqual(after)
    expect((await push(command([], [{ type: 'tag', id, base: 3 }])))[0]).toMatchObject({
      status: 'accepted',
      guards: removed?.members,
    })
    expect((await push(put(id, 'Blocked', 3)))[0]?.status).toBe('conflict')
  })

  it('prevents a generated copy after unseen sibling activity without rejecting exact retries', async () => {
    const songId = crypto.randomUUID(),
      id = crypto.randomUUID()
    const parent = { type: 'song' as const, id: songId, base: 1 }
    const body = { songId, name: 'Box', source: 'Original' }
    const [created] = await push(
      command([
        {
          ...parent,
          op: 'put',
          base: null,
          body: {
            title: 'Container',
            language: null,
            isDraft: false,
            isFavorite: false,
            isArchived: false,
          },
        },
        { type: 'arrangement', id, base: null, op: 'put', body },
      ]),
    )
    const through = created?.members[1]?.seq
    if (!through) throw new Error('Missing original')
    const guards = [parent, { type: 'arrangement' as const, id, base: 1 }].sort((left, right) =>
      left.id < right.id ? -1 : 1,
    )
    const copy = (name: string) => ({
      ...command(
        [
          {
            type: 'arrangement',
            op: 'put',
            id: crypto.randomUUID(),
            base: null,
            body: { ...body, name },
          },
        ],
        guards,
      ),
      childrenThrough: through,
    })
    const first = copy('Box (copy)')
    const unrelated = put(crypto.randomUUID(), 'Elsewhere')
    await push(unrelated)
    const [accepted] = await push(first)
    expect(accepted?.status).toBe('accepted')
    const stale = copy(' Box (COPY) ')
    const prior = await state()
    const [blocked] = await push(stale)
    expect(blocked).toMatchObject({
      status: 'conflict',
      reason: 'REVISION',
      members: [{ state: 'absent' }],
    })
    expect((await state())?.head).toBe(prior?.head)
    expect((await push(first))[0]).toEqual({ ...accepted, status: 'already-applied' })
    expect((await push(stale))[0]).toEqual(blocked)
    expect((await push({ ...first, childrenThrough: through - 1 }))[0]?.reason).toBe('ID_REUSE')
    const head = accepted?.members[0]?.seq
    if (!head) throw new Error('Missing created sequence')
    expect((await push({ ...copy('Another'), childrenThrough: head + 1 }))[0]?.reason).toBe(
      'REVISION',
    )
    expect((await push({ ...copy('Another'), childrenThrough: head }))[0]?.status).toBe('accepted')
  })

  it('keeps a live chart when stale devices delete opposite siblings', async () => {
    const song = { type: 'song' as const, id: crypto.randomUUID(), base: 1 }
    const chart = (name: string) => ({
      type: 'arrangement' as const,
      id: crypto.randomUUID(),
      base: null,
      op: 'put' as const,
      body: { songId: song.id, name, source: 'Inventory' },
    })
    const first = chart('First'),
      second = chart('Second')
    const create = command([
      {
        ...song,
        op: 'put',
        base: null,
        body: {
          title: 'Container',
          language: null,
          isFavorite: false,
          isArchived: false,
          isDraft: false,
        },
      },
      first,
      second,
    ])
    expect((await push(create))[0]?.status).toBe('accepted')
    const remove = (id: string, keeper: string) =>
      command(
        [
          { type: 'arrangement', id, op: 'delete', base: 1 },
          { type: 'arrangement', id: keeper, op: 'retain', base: 1 },
        ],
        [song],
      )
    expect((await push(remove(first.id, second.id)))[0]?.status).toBe('accepted')
    const before = await state()
    expect((await push(remove(second.id, first.id)))[0]?.status).toBe('conflict')
    expect((await state())?.head).toBe(before?.head)
    expect(
      (await push(command([], [{ type: 'arrangement', id: second.id, base: 2 }])))[0]?.guards[0]
        ?.state,
    ).toBe('live')
  })

  it('refuses a second physical link or folded tag label without publishing either duplicate', async () => {
    const songId = crypto.randomUUID(),
      tagId = crypto.randomUUID()
    const link = () => ({
      type: 'songTag' as const,
      id: crypto.randomUUID(),
      op: 'put' as const,
      base: null,
      body: { songId, tagId },
    })
    const original = command([
      {
        type: 'song',
        op: 'put',
        id: songId,
        base: null,
        body: {
          title: 'Container',
          language: null,
          isFavorite: false,
          isArchived: false,
          isDraft: false,
        },
      },
      ...put(tagId, 'Région').members,
      link(),
    ])
    expect((await push(original))[0]?.status).toBe('accepted')
    const before = await state()
    const guards = [
      { id: songId, type: 'song' as const, base: 1 },
      { id: tagId, type: 'tag' as const, base: 1 },
    ].sort((left, right) => left.id.localeCompare(right.id))
    for (const duplicate of [command([link()], guards), put(crypto.randomUUID(), 'REGION')]) {
      const [conflict] = await push(duplicate)
      expect(conflict?.status).toBe('conflict')
      expect(await push(duplicate)).toEqual([conflict])
      expect((await state())?.head).toBe(before?.head)
    }
  })

  it('checks the complete ordered membership before renumbering or deleting any entry', async () => {
    const setlistId = crypto.randomUUID(),
      arrangementId = crypto.randomUUID()
    const list = { id: setlistId, type: 'setlist' as const, base: 1 }
    const missing = { id: arrangementId, type: 'arrangement' as const, base: null }
    const entry = (position: number) => ({
      type: 'setlistEntry' as const,
      op: 'put' as const,
      id: crypto.randomUUID(),
      base: null,
      body: { setlistId, arrangementId, position, keyOverride: null, capoOverride: null },
    })
    const left = entry(0),
      right = entry(1),
      extra = entry(2)
    expect(
      (
        await push(
          command(
            [{ ...list, op: 'put', base: null, body: { name: 'Schedule' } }, left, right],
            [missing],
          ),
        )
      )[0]?.status,
    ).toBe('accepted')
    const guards = [list, missing].sort((a, b) => (a.id < b.id ? -1 : 1))
    const swap = () => ({
      ...command(
        [
          { ...right, base: 1, body: { ...right.body, position: 0 } },
          { ...left, base: 1, body: { ...left.body, position: 1 } },
        ],
        [...guards],
      ),
      order: { setlistId, entries: [left.id, right.id] },
    })
    const stale = { ...swap(), order: { setlistId, entries: [right.id, left.id] } }
    expect((await push(stale))[0]?.reason).toBe('REVISION')
    expect((await push(command([extra], guards)))[0]?.status).toBe('accepted')
    const staleAppend = command([entry(2)], guards)
    const afterAppend = await state()
    const [duplicate] = await push(staleAppend)
    expect(duplicate?.status).toBe('conflict')
    expect(await push(staleAppend)).toEqual([duplicate])
    expect((await state())?.head).toBe(afterAppend?.head)
    const prior = await state()
    const refused = swap()
    const [blocked] = await push(refused)
    expect(blocked).toMatchObject({ status: 'conflict', reason: 'LIVE_CHILDREN' })
    expect(JSON.stringify(blocked)).not.toContain(extra.id)
    expect((await state())?.head).toBe(prior?.head)
    const reviewed = swap()
    reviewed.order.entries.push(extra.id)
    reviewed.guards.push({ id: extra.id, type: 'setlistEntry', base: 1 })
    reviewed.guards.sort((a, b) => (a.id < b.id ? -1 : 1))
    const [accepted] = await push(reviewed)
    expect(accepted?.status).toBe('accepted')
    expect((await push(reviewed))[0]).toEqual({ ...accepted, status: 'already-applied' })
    expect((await push(refused))[0]).toEqual(blocked)
  })

  it('guards a missing entry link without claiming a future arrangement', async () => {
    const setlistId = crypto.randomUUID(),
      arrangementId = crypto.randomUUID(),
      id = crypto.randomUUID()
    const guards = [
      { type: 'setlist' as const, id: setlistId, base: 1 },
      { type: 'arrangement' as const, id: arrangementId, base: null },
    ].sort((left, right) => (left.id < right.id ? -1 : 1))
    const body = {
      setlistId,
      arrangementId,
      position: 17,
      keyOverride: null,
      capoOverride: null,
      songTitle: 'Cached title',
      arrangementName: 'Cached name',
    }
    const [start] = await push(
      command(
        [
          { type: 'setlist', op: 'put', base: null, id: setlistId, body: { name: 'Schedule' } },
          { type: 'setlistEntry', op: 'put', base: null, id, body },
        ],
        [{ type: 'arrangement', id: arrangementId, base: null }],
      ),
    )
    expect(start?.status).toBe('accepted')
    const edit = (base: number, notes: string) =>
      command([{ type: 'setlistEntry', id, base, op: 'put', body: { ...body, notes } }], guards)
    const first = edit(1, 'Local')
    const [accepted] = await push(first)
    expect(accepted?.status).toBe('accepted')
    expect(accepted?.guards.find((item) => item.id === arrangementId)).toMatchObject({
      state: 'absent',
      revision: null,
    })
    const songId = crypto.randomUUID()
    const [occupied] = await push(
      command([
        {
          type: 'song',
          id: songId,
          op: 'put',
          base: null,
          body: {
            title: 'Container',
            language: null,
            isDraft: false,
            isArchived: false,
            isFavorite: false,
          },
        },
        {
          type: 'arrangement',
          id: arrangementId,
          op: 'put',
          base: null,
          body: { songId, name: 'New', source: 'New' },
        },
      ]),
    )
    expect(occupied?.status).toBe('accepted')
    const prior = await state()
    const [stale] = await push(edit(2, 'Different'))
    expect(stale).toMatchObject({
      status: 'conflict',
      reason: 'REVISION',
      members: accepted?.members,
    })
    expect(stale?.guards.find((item) => item.id === arrangementId)).toEqual(occupied?.members[1])
    expect((await push(first))[0]).toEqual({ ...accepted, status: 'already-applied' })
    expect((await state())?.head).toBe(prior?.head)
  })

  it('pins child activity to the requested historical cut, not the current directory', async () => {
    const id = crypto.randomUUID(),
      child = crypto.randomUUID()
    const song = { id, type: 'song' as const, base: 1 }
    const [created] = await push(
      command([
        {
          ...song,
          op: 'put',
          base: null,
          body: {
            title: 'Box',
            language: null,
            isDraft: false,
            isArchived: false,
            isFavorite: false,
          },
        },
        {
          id: child,
          type: 'arrangement',
          op: 'put',
          base: null,
          body: { songId: id, name: 'Container', source: 'Content' },
        },
      ]),
    )
    const first = created?.members[1]
    if (!first?.seq) throw new Error('Missing child')
    const full = async (high: number | null = null, total: number | null = null) => {
      let after = 0
      for (;;) {
        const result = await post('sync/v2/page', { ...scope, mode: 'full', high, total, after })
        expect(result.status).toBe(200)
        const page = V2PageSchema.parse(await result.json())
        if (page.items.some((item) => item.fact.id === id)) return page
        if (page.next === null || page.next <= after) throw new Error('Missing requested song')
        after = page.next
        high = page.high
        total = page.total
      }
    }
    const original = await full()
    expect(original.activity).toContainEqual({ id, seq: first.seq, at: first.updatedAt })
    const [protectedChild] = await push(
      command([{ op: 'retain', type: 'arrangement', id: child, base: 1 }], [song]),
    )
    expect(protectedChild?.status).toBe('accepted')
    expect((await full()).activity).toEqual(original.activity)
    const remove = command([{ op: 'delete', type: 'arrangement', id: child, base: 2 }], [song])
    const [deleted] = await push(remove)
    const gone = deleted?.members[0]
    if (!gone?.seq) throw new Error('Missing tombstone')
    expect((await full()).activity).toContainEqual({ id, seq: gone.seq, at: gone.updatedAt })
    expect(await full(original.high, original.total)).toEqual(original)
    expect((await push(remove))[0]?.status).toBe('already-applied')
  })

  it('protects remaining children, never resurrects and preserves the ledger on budget refusal', async () => {
    const parent = crypto.randomUUID()
    const child = crypto.randomUUID()
    const missing = crypto.randomUUID()
    const create = command(
      [
        { id: parent, type: 'setlist', base: null, op: 'put', body: { name: 'Shelf' } },
        {
          id: child,
          type: 'setlistEntry',
          base: null,
          op: 'put',
          body: {
            setlistId: parent,
            arrangementId: missing,
            position: 0,
            keyOverride: null,
            capoOverride: null,
          },
        },
      ],
      [{ id: missing, type: 'arrangement', base: null }],
    )
    expect((await push(create))[0]?.status).toBe('accepted')
    const drop = { op: 'delete', id: parent, base: 1, type: 'setlist' } as const
    const stale = command([drop])
    expect((await push(stale))[0]?.reason).toBe('LIVE_CHILDREN')
    const both = command(
      [{ op: 'delete', id: child, type: 'setlistEntry', base: 1 }, drop],
      create.guards,
    )
    expect((await push(both))[0]?.members.map((fact) => fact.state)).toEqual([
      'tombstone',
      'tombstone',
    ])
    expect((await push(stale))[0]?.reason).toBe('LIVE_CHILDREN')
    expect(
      (await push(command([{ ...drop, base: 2, op: 'put', body: { name: 'Cannot revive' } }])))[0]
        ?.status,
    ).toBe('conflict')
    const before = await state()
    await worker.db
      .prepare('UPDATE sync_v2_control SET writes_left=0 WHERE library_id=?')
      .bind(libraryId)
      .run()
    const refused = put(crypto.randomUUID(), 'Not applied')
    const response = await post('sync/v2/push', { ...scope, commands: [refused] })
    expect(response.status).toBe(503)
    expect(response.headers.has('retry-after')).toBe(true)
    expect(await state()).toEqual(before)
    expect(
      await worker.db
        .prepare('SELECT 1 FROM sync_v2_ledger WHERE op_id=?')
        .bind(refused.opId)
        .first(),
    ).toBeNull()
    expect((await push(create))[0]?.status).toBe('already-applied')
  })
})
