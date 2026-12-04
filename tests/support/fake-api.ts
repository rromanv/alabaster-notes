import type { MeResponse } from '../../src/shared/api/me'
import type { SnapshotItem, SnapshotTotals } from '../../src/shared/api/snapshot'
import { ENTITY_TYPES, type EntityType } from '../../src/shared/entities'
import type { HttpDeps } from '@/api/http'

/**
 * An in-memory API for client tests (A3 PLAN.md §9.1): `/api/me`, `/api/devices` and paged
 * `/api/sync/snapshot`, with per-route faults. Records every request.
 */
export const ALICE = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'alice@example.test',
  library: '20000000-0000-4000-8000-000000000001',
}
export const BOB = {
  id: '10000000-0000-4000-8000-000000000002',
  email: 'bob@example.test',
  library: '20000000-0000-4000-8000-000000000002',
}

export const CAROL = {
  id: '10000000-0000-4000-8000-000000000003',
  email: 'carol@example.test',
  library: '20000000-0000-4000-8000-000000000003',
}

export type Account = typeof ALICE

const hex = (n: number) => n.toString(16).padStart(12, '0')

/** A small library: songs (one Spanish), arrangements, a setlist and an entry. */
export function sampleItems(songs = 5): SnapshotItem[] {
  const items: SnapshotItem[] = []
  for (let i = 1; i <= songs; i++) {
    items.push({
      type: 'song',
      id: `50000000-0000-4000-8000-${hex(i)}`,
      revision: 1,
      updatedAt: 1000 + i,
      data: JSON.stringify({
        title: i === 1 ? 'Canción de Ñandú' : `Song ${i}`,
        language: i === 1 ? 'es' : 'en',
        isFavorite: false,
        isDraft: i <= 2,
        isArchived: false,
        futureField: { kept: true },
      }),
    })
    items.push({
      type: 'arrangement',
      id: `60000000-0000-4000-8000-${hex(i)}`,
      revision: 2,
      updatedAt: 2000 + i,
      data: JSON.stringify({
        songId: `50000000-0000-4000-8000-${hex(i)}`,
        name: 'Original',
        source: '[G]Grace',
      }),
    })
  }
  items.push({
    type: 'setlist',
    id: '70000000-0000-4000-8000-000000000001',
    revision: 1,
    updatedAt: 3000,
    data: JSON.stringify({ name: 'Sunday' }),
  })
  items.push({
    type: 'setlistEntry',
    id: '80000000-0000-4000-8000-000000000001',
    revision: 1,
    updatedAt: 3000,
    data: JSON.stringify({
      setlistId: '70000000-0000-4000-8000-000000000001',
      position: 0,
      arrangementId: 'fffffff0-0000-4000-8000-000000000000',
      keyOverride: null,
      capoOverride: 2,
    }),
  })
  return items.sort((a, b) => (a.id < b.id ? -1 : 1))
}

export function totalsOf(items: readonly SnapshotItem[]): SnapshotTotals {
  const totals = Object.fromEntries(ENTITY_TYPES.map((type) => [type, 0])) as Record<
    EntityType,
    number
  >
  for (const item of items) totals[item.type] += 1
  return totals
}

export type Fault = (path: string, init: RequestInit) => Response | null

export interface FakeApi {
  /** Who is signed in; null means Access would redirect to sign-in. */
  signedIn: Account | null
  /** Libraries by owner ID. */
  libraries: Map<string, { readonly id: string; readonly name: string; items: SnapshotItem[] }>
  pageSize: number
  cursor: number
  readonly requests: string[]
  readonly devices: { readonly userId: string; readonly deviceId: string }[]
  /** One-shot or persistent faults, checked in order before the route. */
  faults: Fault[]
  online: boolean
  readonly http: HttpDeps
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  })

export const envelope = (code: string, status: number, headers: Record<string, string> = {}) =>
  json({ error: { code, message: code } }, status, headers)

/** A response that looks like the browser's `redirect: 'manual'` view of a 302. */
export function opaqueRedirect(): Response {
  const response = new Response(null, { status: 200 })
  Object.defineProperty(response, 'type', { value: 'opaqueredirect' })
  Object.defineProperty(response, 'status', { value: 0 })
  return response
}

export function fakeApi(): FakeApi {
  const api: FakeApi = {
    signedIn: ALICE,
    libraries: new Map([
      [ALICE.id, { id: ALICE.library, name: 'Alice songbook', items: sampleItems() }],
      [BOB.id, { id: BOB.library, name: 'Bob songbook', items: sampleItems(2) }],
      [CAROL.id, { id: CAROL.library, name: 'Carol songbook', items: sampleItems(1) }],
    ]),
    pageSize: 4,
    cursor: 7,
    requests: [],
    devices: [],
    faults: [],
    online: true,
    http: {
      online: () => api.online,
      now: () => 0,
      fetch: (input: string, init: RequestInit) => {
        const method = init.method ?? 'GET'
        api.requests.push(`${method} ${input}`)
        if (!api.online) return Promise.reject(new TypeError('Failed to fetch'))
        for (const fault of api.faults) {
          const response = fault(input, init)
          if (response !== null) return Promise.resolve(response)
        }
        return Promise.resolve(route(api, input, init))
      },
    },
  }
  return api
}

function route(api: FakeApi, input: string, init: RequestInit): Response {
  const user = api.signedIn
  if (user === null) return opaqueRedirect()
  const url = new URL(input, 'https://app.test')
  const library = api.libraries.get(user.id)
  if (url.pathname === '/api/me') {
    const me: MeResponse = {
      user: { id: user.id, email: user.email },
      libraries: library === undefined ? [] : [{ id: library.id, name: library.name }],
    }
    return json(me)
  }
  if (url.pathname === '/api/devices' && init.method === 'POST') {
    const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
      libraryId: string
      deviceId: string
      label: string
    }
    // As the Worker: someone else's library is refused before anything is written.
    if (library === undefined || body.libraryId !== library.id) {
      return envelope('LIBRARY_NOT_FOUND', 404)
    }
    api.devices.push({ userId: user.id, deviceId: body.deviceId })
    return json({ device: { id: body.deviceId, label: body.label, registeredAt: 5 } })
  }
  if (url.pathname === '/api/sync/snapshot') {
    if (library === undefined || url.searchParams.get('libraryId') !== library.id) {
      return envelope('LIBRARY_NOT_FOUND', 404)
    }
    const after = url.searchParams.get('after') ?? ''
    const cursor = url.searchParams.get('cursor')
    if (cursor !== null && Number(cursor) !== api.cursor) return envelope('SNAPSHOT_EXPIRED', 410)
    const rest = library.items.filter((item) => item.id > after)
    const items = rest.slice(0, api.pageSize)
    return json({
      libraryId: library.id,
      cursor: String(api.cursor),
      totals: cursor === null ? totalsOf(library.items) : null,
      items,
      next: rest.length > items.length ? (items.at(-1)?.id ?? null) : null,
    })
  }
  return envelope('NOT_FOUND', 404)
}

/** A fault that answers one matching request once, then steps aside. */
/** A fault that fires once. Its response may be null: the side effect only, then the route. */
export function once(
  match: (path: string, init: RequestInit) => boolean,
  response: () => Response | null,
): Fault {
  let used = false
  return (path, init) => {
    if (used || !match(path, init)) return null
    used = true
    return response()
  }
}
