import { describe, expect, it } from 'vitest'

import type { SnapshotItem, SnapshotPage } from '../../../src/shared/api/snapshot'
import type { ApiOutcome } from '@/api/http'
import { downloadSnapshot, MAX_RESTARTS, utf8Bytes, type GetPage } from '@/bootstrap/snapshot'

import { ALICE, sampleItems, totalsOf } from '../../support/fake-api'

/** Snapshot download and validation (A3 PLAN.md §4.4): nothing partial ever passes. */
const LIB = ALICE.library

/** A fixture element that must exist. */
function need<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error('fixture is missing an element')
  return value
}

function pagesOf(items: readonly SnapshotItem[], size: number, cursor = '7'): SnapshotPage[] {
  const pages: SnapshotPage[] = []
  for (let i = 0; i < items.length || pages.length === 0; i += size) {
    const chunk = items.slice(i, i + size)
    pages.push({
      libraryId: LIB,
      cursor,
      totals: i === 0 ? totalsOf(items) : null,
      items: chunk,
      next: i + size < items.length ? (chunk.at(-1)?.id ?? null) : null,
    })
  }
  return pages
}

/** Serves pages in order, checking that the client asks with the previous page's cursor/next. */
function server(pages: SnapshotPage[]): { getPage: GetPage; calls: (string | undefined)[] } {
  const calls: (string | undefined)[] = []
  let index = 0
  return {
    calls,
    getPage: (next) => {
      calls.push(next?.after)
      const page = pages[index++]
      if (page === undefined) throw new Error('asked for a page that does not exist')
      return Promise.resolve({ kind: 'ok', data: page })
    },
  }
}

const download = (getPage: GetPage) => downloadSnapshot({ libraryId: LIB, getPage })

describe('downloadSnapshot', () => {
  it('assembles every page, in order, with each body validated', async () => {
    const items = sampleItems()
    const { getPage, calls } = server(pagesOf(items, 4))
    const result = await download(getPage)
    expect(result.kind).toBe('complete')
    if (result.kind !== 'complete') return
    expect(result.items.map((item) => item.id)).toEqual(items.map((item) => item.id))
    expect(result.cursor).toBe('7')
    expect(calls[0]).toBeUndefined()
    expect(calls.slice(1)).toEqual(
      pagesOf(items, 4)
        .slice(0, -1)
        .map((page) => page.next),
    )
    const spanish = result.items.find((item) => item.type === 'song')
    expect(spanish?.body).toMatchObject({ title: 'Canción de Ñandú', futureField: { kept: true } })
  })

  it('accepts an empty library', async () => {
    const result = await download(server(pagesOf([], 4)).getPage)
    expect(result).toMatchObject({ kind: 'complete', items: [] })
  })

  const broken: [string, (pages: SnapshotPage[]) => SnapshotPage[]][] = [
    [
      'a duplicate ID',
      (p) => [
        { ...need(p[0]), items: [need(need(p[0]).items[0]), ...need(p[0]).items] },
        ...p.slice(1),
      ],
    ],
    [
      'an ID going backwards',
      (p) => [{ ...need(p[0]), items: [...need(p[0]).items].reverse() }, ...p.slice(1)],
    ],
    [
      'next that is not the last item',
      (p) => [{ ...need(p[0]), next: need(need(p[0]).items[0]).id }, ...p.slice(1)],
    ],
    [
      'an empty page that is not the last',
      (p) => [need(p[0]), { ...need(p[1]), items: [], next: need(p[0]).next }, ...p.slice(1)],
    ],
    [
      'a page for another library',
      (p) => [{ ...need(p[0]), libraryId: '20000000-0000-4000-8000-0000000000ff' }, ...p.slice(1)],
    ],
    ['a cursor that changes', (p) => [need(p[0]), { ...need(p[1]), cursor: '8' }, ...p.slice(2)]],
    ['a first page without totals', (p) => [{ ...need(p[0]), totals: null }, ...p.slice(1)]],
    [
      'totals that do not match',
      (p) => [{ ...need(p[0]), totals: { ...need(need(p[0]).totals), song: 99 } }, ...p.slice(1)],
    ],
    [
      'a body that is not JSON',
      (p) => [
        {
          ...need(p[0]),
          items: [{ ...need(need(p[0]).items[0]), data: '{x' }, ...need(p[0]).items.slice(1)],
        },
        ...p.slice(1),
      ],
    ],
    [
      'a body failing its schema',
      (p) => [
        {
          ...need(p[0]),
          items: [
            { ...need(need(p[0]).items[0]), data: '{"name":1}' },
            ...need(p[0]).items.slice(1),
          ],
        },
        ...p.slice(1),
      ],
    ],
  ]
  it.each(broken)('refuses %s and keeps nothing', async (_name, mutate) => {
    const result = await download(server(mutate(pagesOf(sampleItems(), 4))).getPage)
    expect(result.kind).toBe('invalid')
  })

  it('refuses a server that never ends', async () => {
    const items = sampleItems(1)
    const endless: GetPage = () =>
      Promise.resolve({
        kind: 'ok',
        data: { libraryId: LIB, cursor: '1', totals: totalsOf(items), items: [], next: null },
      } as ApiOutcome<SnapshotPage>)
    // Empty pages with next: null end immediately; a looping next is caught by ordering.
    const looping: GetPage = (next) =>
      Promise.resolve({
        kind: 'ok',
        data: {
          libraryId: LIB,
          cursor: '1',
          totals: next === undefined ? totalsOf(items) : null,
          items,
          next: items[0]?.id ?? null,
        },
      })
    expect((await download(endless)).kind).toBe('invalid')
    expect((await download(looping)).kind).toBe('invalid')
  })

  it('the page guard: more pages than the totals allow is refused', async () => {
    const pages = pagesOf(sampleItems(50), 1)
    const small = totalsOf(sampleItems(1))
    const first = need(pages[0])
    pages[0] = { ...first, totals: small }
    const result = await download(server(pages).getPage)
    expect(result).toEqual({ kind: 'invalid', reason: 'more pages than the snapshot can hold' })
  })

  it('the page guard boundary: totals of N allow N + 1 pages, and one page more fails', async () => {
    const items = sampleItems(3)
    /** One item per page, then an empty last page (the server could not tell it was done). */
    const pagesWithEmptyLast = (claimed: readonly SnapshotItem[]): SnapshotPage[] => {
      const pages = pagesOf(items, 1)
      const last = need(pages.at(-1))
      pages[pages.length - 1] = { ...last, next: need(last.items.at(-1)).id }
      pages.push({ libraryId: LIB, cursor: '7', totals: null, items: [], next: null })
      pages[0] = { ...need(pages[0]), totals: totalsOf(claimed) }
      return pages
    }
    // Totals of N allow N + 1 pages.
    const exact = pagesWithEmptyLast(items)
    expect(exact).toHaveLength(items.length + 1)
    expect((await download(server(exact).getPage)).kind).toBe('complete')
    // Totals of N - 1 allow N pages: the same N + 1 pages are two more than that.
    const over = pagesWithEmptyLast(items.slice(0, -1))
    expect(await download(server(over).getPage)).toEqual({
      kind: 'invalid',
      reason: 'more pages than the snapshot can hold',
    })
  })

  it('the byte guard counts real UTF-8 bytes: up to the limit is accepted, one more is not', async () => {
    const items = sampleItems()
    const total = items.reduce((sum, item) => sum + utf8Bytes(item.data), 0)
    const at = (maxBytes: number) =>
      downloadSnapshot({ libraryId: LIB, getPage: server(pagesOf(items, 4)).getPage, maxBytes })
    expect((await at(total)).kind).toBe('complete')
    expect(await at(total - 1)).toEqual({
      kind: 'invalid',
      reason: 'snapshot too large for this device',
    })
  })

  it('utf8Bytes matches TextEncoder, including Spanish, symbols and emoji', () => {
    for (const text of ['', 'a', 'ñ', 'Canción de Ñandú', '€', '🎵', 'x\ud800y', '\udc00']) {
      expect(utf8Bytes(text)).toBe(new TextEncoder().encode(text).byteLength)
    }
  })

  it('restarts after SNAPSHOT_EXPIRED, then completes', async () => {
    const items = sampleItems()
    const pages = pagesOf(items, 4)
    let expired = false
    let index = 0
    const getPage: GetPage = (next) => {
      if (next !== undefined && !expired) {
        expired = true
        index = 0
        return Promise.resolve({ kind: 'expired' })
      }
      return Promise.resolve({ kind: 'ok', data: need(pages[index++]) })
    }
    const result = await download(getPage)
    expect(result.kind).toBe('complete')
  })

  it(`gives up after ${MAX_RESTARTS} restarts, retryably`, async () => {
    let calls = 0
    const getPage: GetPage = () => {
      calls += 1
      return Promise.resolve({ kind: 'expired' })
    }
    expect((await download(getPage)).kind).toBe('restarts-exhausted')
    expect(calls).toBe(MAX_RESTARTS + 1)
  })

  it('stops on a failure and reports it', async () => {
    const result = await download(() => Promise.resolve({ kind: 'retry', retryAfterMs: 5 }))
    expect(result).toEqual({ kind: 'stopped', failure: { kind: 'retry', retryAfterMs: 5 } })
  })
})
