import { describe, expect, it } from 'vitest'

import {
  beforeClaim,
  fitsStatements,
  statementCost,
  V2CommandSchema,
  V2PushSchema,
  type V2Command,
} from '../../../src/shared/api/sync-v2'
import {
  canonicalJson,
  encodedSize,
  fingerprint as digest,
  parsePortableJson,
} from '../../../src/shared/lossless-json'

const fingerprint = (value: unknown) =>
  digest(value, (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))

const id = () => crypto.randomUUID()
const create = () => ({ op: 'put', type: 'tag', id: id(), base: null, body: { label: 'Box' } })
const command = (length: number) => ({
  opId: id(),
  kind: 'change',
  guards: [],
  members: Array.from({ length }, create),
})
const scope = { libraryId: id(), deviceId: id(), epoch: id() }

describe('FS1 portable records', () => {
  it('selects only a whole independent prefix within the SQL and byte budgets', () => {
    const retains = (length: number): V2Command => ({
      ...command(0),
      kind: 'change',
      members: Array.from({ length }, () => ({ op: 'retain', id: id(), type: 'tag', base: 1 })),
    })
    const small = retains(12)
    expect(statementCost(small)).toBe(14)
    expect(statementCost(retains(25))).toBe(18)
    expect(beforeClaim(scope, [small, retains(13)])?.commands).toHaveLength(2)
    const large = retains(14)
    const companion = retains(11)
    expect(fitsStatements([large, companion])).toBe(false)
    expect(beforeClaim(scope, [large, companion])?.commands).toEqual([large])
    expect(beforeClaim(scope, [companion])?.commands).toEqual([companion])
    expect(beforeClaim(scope, [retains(26), small])).toBeNull()
    const padded = V2CommandSchema.parse({
      ...command(1),
      members: Array.from({ length: 9 }, () => ({
        ...create(),
        body: { label: 'Box', extra: 'x'.repeat(60000) },
      })),
    })
    expect(beforeClaim(scope, [padded])).toBeNull()
  })

  it('keeps UTF-16 key order, extension arrays and exact metadata code units', async () => {
    const value = { '2': 0, '10': 1, nested: [{ label: '\ud800' }, false, null] }
    const text = canonicalJson(value)
    expect(text).toBe('{"10":1,"2":0,"nested":[{"label":"\\ud800"},false,null]}')
    expect(parsePortableJson(text, 100)).toEqual(value)
    expect(await fingerprint(value)).toEqual(
      await fingerprint({ nested: value.nested, '10': 1, '2': 0 }),
    )
    expect(await fingerprint(value)).not.toEqual(
      await fingerprint({ ...value, nested: [...value.nested].reverse() }),
    )
  })
  it.each([
    '{"a":1,"\\u0061":2}',
    '[{"x":0,"x":1}]',
    '{"__proto__":{}}',
    '-0',
    '1e309',
    '0.100000000000000001',
    '9007199254740993',
    '[1,]',
    '{"x":true} false',
  ])('refuses ambiguous wire input %s', (text) => {
    expect(() => parsePortableJson(text, 100)).toThrow()
  })
  it('rejects bytes and in-memory data that cannot round-trip', () => {
    expect(encodedSize('A\u00e9\u0800\ud800\udc00')).toBe(10)
    expect(() => parsePortableJson('"\u00e9"', 3)).toThrow()
    for (const invalid of [undefined, NaN, new Date(), Array(1), { x: undefined }])
      expect(() => canonicalJson(invalid)).toThrow()
  })
  it('bounds commands independently of the combined physical key budget', () => {
    const accept = (...commands: unknown[]) =>
      V2PushSchema.safeParse({ ...scope, commands }).success
    expect(accept(command(12), command(13))).toBe(true)
    expect(accept(command(12), command(14))).toBe(false)
    expect(accept(command(1), command(1), command(1))).toBe(false)
    const first = command(1)
    expect(
      accept(first, {
        ...command(1),
        guards: [{ id: first.members[0]?.id, type: 'song', base: null }],
      }),
    ).toBe(false)
    expect(accept({ ...command(25), guards: [{ id: id(), type: 'tag', base: 1 }] })).toBe(false)
    expect(
      accept({ ...first, members: [{ ...create(), body: { label: 'Box', userId: id() } }] }),
    ).toBe(false)
    expect(
      accept({
        ...first,
        members: [
          {
            ...create(),
            type: 'arrangement',
            body: { name: 'Box', songId: id(), source: '\ud800' },
          },
        ],
      }),
    ).toBe(false)
    expect(
      accept({ ...first, members: [{ ...create(), body: { label: '\ud800', extra: [1, 2] } }] }),
    ).toBe(true)
  })
})
