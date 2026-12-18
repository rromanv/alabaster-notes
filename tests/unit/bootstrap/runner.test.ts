import { IDBObjectStore } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'

import { AccountRuntime, type AccountState } from '@/bootstrap/runner'
import { createDeviceRegistry } from '@/db/device-db'
import { openExistingLibrary } from '@/db/library-schema'
import { libraryDbName } from '@/db/names'
import type { ManagedDatabase } from '@/db/open'
import { readActiveProfile } from '@/db/profiles'
import { libraryTables } from '@/db/records'
import { accountNotice, songbookEntry } from '@/readiness/copy-map'

import { ALICE, BOB, CAROL, envelope, fakeApi, once, type FakeApi } from '../../support/fake-api'
import {
  databaseNames,
  eventually,
  freshIndexedDb,
  rawDelete,
  type TestIndexedDb,
} from '../../support/idb'

/**
 * The enrollment runner (A3 PLAN.md §4.3–4.5, §15 C1, C4, C5, C8) over fake-indexeddb and an
 * in-memory API. Two runtimes on one IndexedDB factory stand in for two tabs.
 */
function freshState(): AccountState {
  return {
    profile: null,
    session: 'unknown',
    bootstrap: 'idle',
    progress: null,
    mismatch: null,
    counts: null,
    outbox: 0,
    library: 'unknown',
    libraryStorage: null,
  }
}

/** One BroadcastChannel bus and one Web Lock shared by every tab in a test. */
function browser() {
  const listeners = new Map<string, Set<(event: MessageEvent<unknown>) => void>>()
  // One queue per lock name, like Web Locks: the switch nests the account lock in its own.
  const tails = new Map<string, Promise<unknown>>()
  return {
    locks: {
      request<T>(name: string, callback: () => Promise<T>): Promise<T> {
        const run = (tails.get(name) ?? Promise.resolve()).then(callback, callback)
        tails.set(
          name,
          run.catch(() => undefined),
        )
        return run
      },
    },
    createChannel(name: string): BroadcastChannel {
      const own = new Set<(event: MessageEvent<unknown>) => void>()
      const all = listeners.get(name) ?? new Set()
      listeners.set(name, all)
      const channel = {
        addEventListener: (_type: string, listener: (event: MessageEvent<unknown>) => void) => {
          own.add(listener)
          all.add(listener)
        },
        postMessage: (data: unknown) => {
          for (const listener of all) {
            if (!own.has(listener))
              queueMicrotask(() => {
                listener({ data } as MessageEvent)
              })
          }
        },
        close: () => {
          for (const listener of own) all.delete(listener)
        },
      }
      return channel as unknown as BroadcastChannel
    },
  }
}

interface Tab {
  readonly runtime: AccountRuntime
  readonly state: AccountState
  readonly registry: ManagedDatabase
  readonly navigations: string[]
}

async function openTab(
  idb: TestIndexedDb,
  api: FakeApi,
  shared = browser(),
  ids: () => string = () => crypto.randomUUID(),
  now: () => number = () => Date.now(),
  wrapState: (state: AccountState) => AccountState = (state) => state,
): Promise<Tab> {
  const registry = createDeviceRegistry(idb.deps)
  expect(await registry.open()).toBe('open')
  const state = wrapState(freshState())
  const navigations: string[] = []
  const runtime = new AccountRuntime({
    state,
    registry,
    indexedDb: idb.deps,
    http: api.http,
    label: 'Test',
    online: () => api.online,
    navigate: (path) => {
      navigations.push(path)
    },
    locks: shared.locks,
    createChannel: (name) => shared.createChannel(name),
    sleep: () => Promise.resolve(),
    random: () => 0,
    newId: ids,
    now,
  })
  await runtime.refresh()
  return { runtime, state, registry, navigations }
}

function close(...tabs: Tab[]): void {
  for (const tab of tabs) {
    tab.runtime.stop()
    tab.registry.dispose()
  }
}

async function songsIn(idb: TestIndexedDb, libraryId: string): Promise<number | null> {
  const handle = openExistingLibrary(libraryId, idb.deps)
  try {
    if ((await handle.open()) !== 'open' || handle.db === null) return null
    return await libraryTables(handle.db).songs.count()
  } finally {
    handle.dispose()
  }
}

const snapshotRequests = (api: FakeApi) =>
  api.requests.filter((request) => request.includes('/api/sync/snapshot')).length

describe('AccountRuntime enrollment', () => {
  it('enrolls a fresh device: profile, device, snapshot, one commit, complete', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    expect(tab.state.library).toBe('absent')
    await tab.runtime.run('launch')
    expect(tab.state.library).toBe('complete')
    expect(tab.state.counts).toEqual({ songs: 5, drafts: 2, setlists: 1 })
    expect(tab.state.profile).toEqual({
      userId: ALICE.id,
      email: ALICE.email,
      libraryId: ALICE.library,
    })
    expect(api.devices).toHaveLength(1)
    expect(api.requests).toContain('POST /api/devices')
    expect(snapshotRequests(api)).toBeGreaterThanOrEqual(2)
    const registry = tab.registry.db
    expect(registry === null ? null : (await readActiveProfile(registry))?.deviceRegisteredAt).toBe(
      5,
    )
    close(tab)
  })

  it('never runs offline, and a later online run completes', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.online = false
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(api.requests).toEqual([])
    expect(tab.state.session).toBe('offline')
    api.online = true
    await tab.runtime.run('online')
    expect(tab.state.library).toBe('complete')
    close(tab)
  })

  it('a signed-out session writes nothing and asks to sign in; Sign In navigates to /api/me', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.signedIn = null
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(tab.state.session).toBe('signed-out')
    expect(tab.state.library).toBe('absent')
    expect(await databaseNames(idb.raw)).toEqual(['alabaster-device'])
    await tab.runtime.signIn()
    expect(tab.navigations).toEqual(['/api/me'])
    close(tab)
  })

  it('bounded retries on 503, then the unreachable state; nothing written', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.faults = [
      (path) =>
        path.startsWith('/api/sync/snapshot') ? new Response('down', { status: 503 }) : null,
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(tab.state.bootstrap).toBe('unreachable')
    expect(snapshotRequests(api)).toBe(3)
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    close(tab)
  })

  it('recovers from two one-shot 503s', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const snapshot = (path: string) => path.startsWith('/api/sync/snapshot')
    api.faults = [
      once(snapshot, () => envelope('SERVICE_UNAVAILABLE', 503, { 'Retry-After': '0' })),
      once(snapshot, () => envelope('SERVICE_UNAVAILABLE', 503, { 'Retry-After': '0' })),
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(tab.state.library).toBe('complete')
    close(tab)
  })

  it('an identity change during the download commits nothing', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    let meCalls = 0
    api.faults = [
      (path) => {
        if (path !== '/api/me') return null
        meCalls += 1
        if (meCalls === 2) api.signedIn = BOB
        return null
      },
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    expect(tab.state.library).toBe('incomplete')
    // The person sees who is signed in now, with Switch (PR #5 review).
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    expect(tab.state.bootstrap).toBe('idle')
    close(tab)
  })

  it('a persisted pagehide aborts the run and nothing is committed', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    let tab: Tab | null = null
    api.faults = [
      (path) => {
        if (path.includes('after=')) tab?.runtime.suspend()
        return null
      },
    ]
    tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    // No download line is left behind, and the restored page resumes at once (§4.5).
    expect(tab.state.bootstrap).toBe('idle')
    expect(tab.state.progress).toBeNull()
    api.faults = []
    await tab.runtime.run('pageshow')
    expect(tab.state.library).toBe('complete')
    close(tab)
  })

  it('recovery: a profile whose library is gone downloads again without a second device', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const first = await openTab(idb, api)
    await first.runtime.run('launch')
    close(first)
    await rawDelete(idb.raw, libraryDbName(ALICE.library))
    const second = await openTab(idb, api)
    expect(second.state.library).toBe('incomplete')
    await second.runtime.run('launch')
    expect(second.state.library).toBe('complete')
    expect(api.devices).toHaveLength(1)
    close(second)
  })

  it('a library database that cannot open is a storage error, starts no run, and Try Again recovers (§15 C5)', async () => {
    let failLibrary = true
    const idb = freshIndexedDb((raw) => ({
      open: (name, version) => {
        if (failLibrary && name.startsWith('alabaster-library-')) {
          throw new DOMException('unavailable', 'UnknownError')
        }
        return raw.open(name, version)
      },
    }))
    const api = fakeApi()
    const setup = await openTab(idb, api)
    failLibrary = false
    await setup.runtime.run('launch')
    close(setup)

    failLibrary = true
    const tab = await openTab(idb, api)
    expect(tab.state.libraryStorage).toBe('unavailable')
    const before = api.requests.length
    await tab.runtime.run('launch')
    expect(api.requests.length).toBe(before)
    failLibrary = false
    await tab.runtime.retryLibrary()
    expect(tab.state.libraryStorage).toBeNull()
    expect(tab.state.library).toBe('complete')
    close(tab)
  })
})

describe('AccountRuntime sessions, switches and reconnects', () => {
  it('control: a signed-out session is not stopped, so past the throttle a visible run asks again', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.signedIn = null
    let clock = 1_000_000
    const tab = await openTab(idb, api, browser(), undefined, () => clock)
    await tab.runtime.run('launch')
    const before = api.requests.length
    await tab.runtime.run('visible')
    expect(api.requests.length).toBe(before)
    clock += 60 * 60_000
    await tab.runtime.run('visible')
    expect(api.requests.length).toBe(before + 1)
    close(tab)
  })

  it('a confirmed switch names one account: if the session changed meanwhile, nothing switches', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    // The person is looking at "Switch to bob" when the session becomes carol's.
    api.signedIn = CAROL
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(tab.state.mismatch).toEqual({ email: CAROL.email, userId: CAROL.id })
    expect(await songsIn(idb, CAROL.library)).toBeNull()
    expect(await songsIn(idb, BOB.library)).toBeNull()
    expect(api.devices).toHaveLength(1)
    close(tab)
  })

  it('a session that changes before device registration registers nothing to the other account', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.faults = [
      once(
        (path, init) => path === '/api/devices' && init.method === 'POST',
        () => {
          api.signedIn = BOB
          return null
        },
      ),
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(api.devices).toEqual([])
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    const registry = tab.registry.db
    const profile = registry === null ? null : await readActiveProfile(registry)
    expect(profile?.userId).toBe(ALICE.id)
    expect(profile?.deviceRegisteredAt).toBeNull()
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    close(tab)
  })

  it('a full device while saving the profile is the storage-full line; Try Again resumes', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const put = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put')
    const original = put?.value as IDBObjectStore['put']
    let full = true
    Object.defineProperty(IDBObjectStore.prototype, 'put', {
      configurable: true,
      value: function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        if (full && this.name === 'profiles') throw new DOMException('full', 'QuotaExceededError')
        return original.apply(this, args)
      },
    })
    try {
      const tab = await openTab(idb, api)
      await tab.runtime.run('launch')
      expect(tab.state.bootstrap).toBe('storage-full')
      expect(tab.state.progress).toBeNull()
      expect(snapshotRequests(api)).toBe(0)
      full = false
      await tab.runtime.run('try-again')
      expect(tab.state.library).toBe('complete')
      close(tab)
    } finally {
      if (put !== undefined) Object.defineProperty(IDBObjectStore.prototype, 'put', put)
    }
  })

  it('a session that ends after a mismatch clears it: Sign In, not Switch', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    expect(tab.state.mismatch).not.toBeNull()
    api.signedIn = null
    await tab.runtime.run('try-again')
    expect(tab.state.session).toBe('signed-out')
    expect(tab.state.mismatch).toBeNull()
    close(tab)
  })

  it('a reconnect resumes a run the connection cut short, inside the throttle', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.faults = [
      once(
        (path, init) => path === '/api/devices' && init.method === 'POST',
        () => {
          api.online = false
          return null
        },
      ),
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(tab.state.library).not.toBe('complete')
    api.online = true
    await tab.runtime.run('online')
    expect(tab.state.library).toBe('complete')
    // Only coming back into view is throttled; a reconnect always checks.
    const before = api.requests.length
    await tab.runtime.run('visible')
    expect(api.requests.length).toBe(before)
    await tab.runtime.run('online')
    expect(api.requests.length).toBe(before + 1)
    close(tab)
  })

  it('a tab that missed the switch message forgets the old mismatch when it refreshes', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    // Separate buses: tab two never hears tab one (bfcache, or no BroadcastChannel).
    const one = await openTab(idb, api, browser())
    await one.runtime.run('launch')
    const two = await openTab(idb, api, browser())
    api.signedIn = BOB
    await one.runtime.run('try-again')
    await two.runtime.run('try-again')
    expect(two.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    await one.runtime.switchAccount(BOB.id)
    await two.runtime.refresh()
    expect(two.state.profile?.userId).toBe(BOB.id)
    expect(two.state.mismatch).toBeNull()
    close(one, two)
  })

  it('"no songbook" for one account clears when another account with a songbook signs in', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.libraries.delete(BOB.id)
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.bootstrap).toBe('no-library')
    api.signedIn = CAROL
    await tab.runtime.run('try-again')
    expect(tab.state.mismatch).toEqual({ email: CAROL.email, userId: CAROL.id })
    expect(tab.state.bootstrap).toBe('idle')
    close(tab)
  })

  it('a reconnect that arrives while the failed run is settling still resumes it', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.faults = [
      once(
        (path, init) => path === '/api/devices' && init.method === 'POST',
        () => {
          api.online = false
          return null
        },
      ),
    ]
    let runtime: AccountRuntime | null = null
    let armed = true
    // The `online` event lands right after the run records "offline", before it settles.
    const wrap = (state: AccountState) =>
      new Proxy(state, {
        set(target, key, value: unknown) {
          Reflect.set(target, key, value)
          if (armed && key === 'session' && value === 'offline') {
            armed = false
            api.online = true
            void runtime?.run('online')
          }
          return true
        },
      })
    const tab = await openTab(idb, api, browser(), undefined, undefined, wrap)
    runtime = tab.runtime
    await tab.runtime.run('launch')
    await eventually(
      () => tab.state.library,
      (library) => library === 'complete',
    )
    expect(armed).toBe(false)
    close(tab)
  })

  it('a session that changes after two 503s still shows the mismatch: the recheck spends no retry', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    let snapshots = 0
    api.faults = [
      (path) => {
        if (!path.startsWith('/api/sync/snapshot')) return null
        snapshots += 1
        if (snapshots <= 2) return envelope('SERVICE_UNAVAILABLE', 503, { 'Retry-After': '0' })
        // The third try: the session is now bob's, so alice's library is "not found".
        if (snapshots === 3) api.signedIn = BOB
        return null
      },
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    expect(tab.state.bootstrap).toBe('idle')
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    close(tab)
  })

  it('a switch the server cannot check says so and keeps Switch; a later Switch completes', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    api.faults = [(path) => (path === '/api/me' ? new Response('down', { status: 503 }) : null)]
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(tab.state.bootstrap).toBe('unreachable')
    expect(accountNotice({ ...tab.state, ownerEmail: ALICE.email }, true)).toEqual({
      body: 'enroll.unreachable',
      action: 'switch',
      actionParams: { current: BOB.email },
    })
    api.faults = []
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.profile?.userId).toBe(BOB.id)
    expect(tab.state.library).toBe('complete')
    close(tab)
  })

  it('a session check retries a 503, then settles: signed in, or unreachable after three tries', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    const me = (path: string) => path === '/api/me'
    api.faults = [once(me, () => envelope('SERVICE_UNAVAILABLE', 503, { 'Retry-After': '0' }))]
    await tab.runtime.run('try-again')
    expect(tab.state.session).toBe('signed-in')

    api.faults = [(path) => (me(path) ? new Response('down', { status: 503 }) : null)]
    const before = api.requests.filter((request) => request === 'GET /api/me').length
    await tab.runtime.run('try-again')
    expect(tab.state.session).toBe('unreachable')
    expect(api.requests.filter((request) => request === 'GET /api/me').length - before).toBe(3)
    close(tab)
  })
})

describe('AccountRuntime denials, switch races and rechecks', () => {
  it.each([
    ['denied', () => envelope('ACCESS_DENIED', 403), 'try-again'],
    [
      'blocked',
      () =>
        new Response('<p>blocked</p>', { status: 403, headers: { 'Content-Type': 'text/html' } }),
      'sign-in',
    ],
  ] as const)(
    '%s stops automatic runs until Try Again and outlasts going offline, its line and action kept (§15 C4)',
    async (session, response, action) => {
      const idb = freshIndexedDb()
      const api = fakeApi()
      api.faults = [(path) => (path === '/api/me' ? response() : null)]
      let clock = 1_000_000
      const tab = await openTab(idb, api, browser(), undefined, () => clock)
      await tab.runtime.run('launch')
      expect(tab.state.session).toBe(session)
      const before = api.requests.length
      // Past every throttle: only the stop keeps these from running.
      clock += 60 * 60_000
      await tab.runtime.run('online')
      await tab.runtime.run('visible')
      expect(api.requests.length).toBe(before)
      api.online = false
      await tab.runtime.run('visible')
      expect(tab.state.session).toBe(session)
      api.online = true
      clock += 60 * 60_000
      await tab.runtime.run('online')
      expect(api.requests.length).toBe(before)
      const signals = { ...tab.state, ownerEmail: null }
      expect(tab.state.library).toBe('absent')
      expect(songbookEntry('absent', signals, true)).toEqual({ body: 'access.denied', action })
      await tab.runtime.run('try-again')
      expect(api.requests.length).toBe(before + 1)
      close(tab)
    },
  )

  it.each([
    ['this tab', false],
    ['another tab', true],
  ] as const)(
    'after a switch in %s, the new account never appears beside the old songbook\'s "complete"',
    async (_where, otherTab) => {
      const idb = freshIndexedDb()
      const api = fakeApi()
      const shared = browser()
      const seen: { library: string; counts: unknown }[] = []
      // Records what the UI would read at the moment the new account is published.
      const watch = (state: AccountState) =>
        new Proxy(state, {
          set(target, key, value: unknown) {
            Reflect.set(target, key, value)
            if (key === 'profile' && (value as AccountState['profile'])?.userId === BOB.id) {
              seen.push({ library: target.library, counts: target.counts })
            }
            return true
          },
        })
      const one = await openTab(
        idb,
        api,
        shared,
        undefined,
        undefined,
        otherTab ? undefined : watch,
      )
      await one.runtime.run('launch')
      const two = otherTab ? await openTab(idb, api, shared, undefined, undefined, watch) : one
      expect(two.state.library).toBe('complete')
      api.signedIn = BOB
      await one.runtime.run('try-again')
      await one.runtime.switchAccount(BOB.id)
      await eventually(
        () => two.state,
        (state) => state.profile?.userId === BOB.id && state.library === 'complete',
      )
      expect(seen.length).toBeGreaterThan(0)
      expect(seen[0]).toEqual({ library: 'unknown', counts: null })
      expect(two.state.counts?.songs).toBe(2)
      close(...(otherTab ? [one, two] : [one]))
    },
  )

  it('an automatic run during a switch joins it: pagehide then aborts the switch, not a bystander', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    api.faults = [
      once(
        (path) => path === '/api/me',
        () => {
          // A reconnect lands mid-switch, then the page is hidden; a real fetch then rejects.
          void tab.runtime.run('online')
          tab.runtime.suspend()
          throw new DOMException('aborted', 'AbortError')
        },
      ),
    ]
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(await songsIn(idb, BOB.library)).toBeNull()
    // The reconnect is not lost: it runs once the switch has settled.
    await eventually(
      () => tab.state.session,
      (session) => session === 'signed-in',
    )
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    close(tab)
  })

  it('a retried switch that finds another account drops the outage line and offers that account', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    api.faults = [(path) => (path === '/api/me' ? new Response('down', { status: 503 }) : null)]
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.bootstrap).toBe('unreachable')
    api.faults = []
    api.signedIn = CAROL
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(tab.state.bootstrap).toBe('idle')
    expect(tab.state.session).toBe('signed-in')
    expect(accountNotice({ ...tab.state, ownerEmail: ALICE.email }, true)).toEqual({
      body: 'account.mismatch',
      params: { current: CAROL.email, owner: ALICE.email },
      action: 'switch',
      actionParams: { current: CAROL.email },
    })
    close(tab)
  })

  it('a session check clears a failed switch: the mismatch and Switch remain, the outage line goes', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    api.faults = [(path) => (path === '/api/me' ? new Response('down', { status: 503 }) : null)]
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.bootstrap).toBe('unreachable')
    api.faults = []
    await tab.runtime.run('try-again')
    expect(tab.state.bootstrap).toBe('idle')
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    expect(accountNotice({ ...tab.state, ownerEmail: ALICE.email }, true)?.body).toBe(
      'account.mismatch',
    )
    close(tab)
  })

  it('the pre-commit recheck finds the songbook gone: "no songbook", and nothing is written', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    let meCalls = 0
    api.faults = [
      (path) => {
        if (path !== '/api/me') return null
        meCalls += 1
        if (meCalls === 2) api.libraries.delete(ALICE.id)
        return null
      },
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(meCalls).toBe(2)
    expect(tab.state.bootstrap).toBe('no-library')
    expect(tab.state.mismatch).toBeNull()
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    close(tab)
  })

  it('a second "not found" in one run ends as failed, after exactly one recheck', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    api.faults = [
      (path) => (path.startsWith('/api/sync/snapshot') ? envelope('LIBRARY_NOT_FOUND', 404) : null),
    ]
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    expect(tab.state.bootstrap).toBe('failed')
    expect(tab.state.progress).toBeNull()
    expect(api.requests.filter((request) => request === 'GET /api/me')).toHaveLength(2)
    expect(snapshotRequests(api)).toBe(2)
    expect(await songsIn(idb, ALICE.library)).toBeNull()
    close(tab)
  })
})

describe('AccountRuntime accounts and tabs', () => {
  it('another account signed in is a mismatch: nothing is downloaded or written', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    const before = snapshotRequests(api)
    await tab.runtime.run('try-again')
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    expect(snapshotRequests(api)).toBe(before)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(await songsIn(idb, BOB.library)).toBeNull()
    close(tab)
  })

  it('a confirmed switch enrolls the new account into its own database and keeps the old one', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    await tab.runtime.switchAccount(BOB.id)
    expect(tab.state.profile?.userId).toBe(BOB.id)
    expect(tab.state.library).toBe('complete')
    expect(await songsIn(idb, BOB.library)).toBe(2)
    expect(await songsIn(idb, ALICE.library)).toBe(5)

    // Switching back to a complete profile downloads nothing.
    api.signedIn = ALICE
    await tab.runtime.run('try-again')
    expect(tab.state.mismatch).toEqual({ email: ALICE.email, userId: ALICE.id })
    const before = snapshotRequests(api)
    await tab.runtime.switchAccount(ALICE.id)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(tab.state.library).toBe('complete')
    expect(snapshotRequests(api)).toBe(before)
    close(tab)
  })

  it('a save that lands after the person confirmed makes the switch ask again (B2 §17 AM5)', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    // The dialog showed no unsynced edits; then a save in another tab queued one.
    const db = tab.runtime.library?.db
    if (db === null || db === undefined) throw new Error('library closed')
    await libraryTables(db).outbox.add({
      opId: '99999999-0000-4000-8000-0000000000aa',
      userId: ALICE.id,
      libraryId: ALICE.library,
      entityType: 'song',
      entityId: '50000000-0000-4000-8000-000000000001',
      baseRevision: 1,
      mutation: { op: 'delete' },
      status: 'pending',
      attempts: 0,
      createdAt: 1,
    })
    expect(await tab.runtime.switchAccount(BOB.id, 0)).toBe('ask-again')
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(tab.state.outbox).toBe(1)
    // Asked again with the right count, it switches.
    const consent = must(await tab.runtime.readCurrentOutboxToken())
    expect(
      await tab.runtime.switchAccount(BOB.id, 1, ALICE.id, ALICE.library, undefined, consent.token),
    ).toBe('switched')
    expect(tab.state.profile?.userId).toBe(BOB.id)
    close(tab)
  })

  it('an open chart no longer as the warning showed it makes the switch ask again (B3 Sol R7)', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    // Checked under the exclusive lock, after the count, just before the pointer moves.
    let checks = 0
    const changed = () => {
      checks += 1
      return Promise.resolve(false)
    }
    const unreadable = () => Promise.reject(new Error('unreadable'))
    expect(await tab.runtime.switchAccount(BOB.id, 0, ALICE.id, ALICE.library, changed)).toBe(
      'ask-again',
    )
    expect(checks).toBe(1)
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(await tab.runtime.switchAccount(BOB.id, 0, ALICE.id, ALICE.library, unreadable)).toBe(
      'ask-again',
    )
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    // Still as shown: it switches.
    const asShown = () => Promise.resolve(true)
    expect(await tab.runtime.switchAccount(BOB.id, 0, ALICE.id, ALICE.library, asShown)).toBe(
      'switched',
    )
    expect(tab.state.profile?.userId).toBe(BOB.id)
    close(tab)
  })

  it('an edit queued while /api/me is still answering makes the switch ask again (AM5, Round 1)', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    // Hold the switch's /api/me open until an edit has been queued.
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let asked: () => void = () => undefined
    const meAsked = new Promise<void>((resolve) => {
      asked = resolve
    })
    const http = api.http as { fetch: typeof api.http.fetch }
    const original = http.fetch
    http.fetch = async (input, init) => {
      if (input.includes('/api/me')) {
        asked()
        await held
      }
      return original(input, init)
    }
    const switching = tab.runtime.switchAccount(BOB.id, 0)
    await meAsked
    const db = tab.runtime.library?.db
    if (db === null || db === undefined) throw new Error('library closed')
    await libraryTables(db).outbox.add({
      opId: '99999999-0000-4000-8000-0000000000ab',
      userId: ALICE.id,
      libraryId: ALICE.library,
      entityType: 'song',
      entityId: '50000000-0000-4000-8000-000000000001',
      baseRevision: 1,
      mutation: { op: 'delete' },
      status: 'pending',
      attempts: 0,
      createdAt: 1,
    })
    release()
    expect(await switching).toBe('ask-again')
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect(tab.state.outbox).toBe(1)
    http.fetch = original
    close(tab)
  })

  it('two tabs: a switch and its download reach the other tab, and bob downloads once (§15 C1)', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const shared = browser()
    const one = await openTab(idb, api, shared)
    await one.runtime.run('launch')
    const two = await openTab(idb, api, shared)
    expect(two.state.library).toBe('complete')

    api.signedIn = BOB
    await one.runtime.run('try-again')
    const before = snapshotRequests(api)
    await one.runtime.switchAccount(BOB.id)
    await eventually(
      () => two.state,
      (state) => state.profile?.userId === BOB.id && state.library === 'complete',
    )
    expect(two.state.counts?.songs).toBe(2)
    // Tab two re-checks under the lock and finds bob complete: no second download.
    await two.runtime.run('try-again')
    const bobPages = snapshotRequests(api) - before
    // Six items in pages of four: two pages, downloaded once.
    expect(bobPages).toBe(2)
    expect(await songsIn(idb, ALICE.library)).toBe(5)
    close(one, two)
  })

  it('a second tab waiting for the lock finds the library complete and downloads nothing', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const shared = browser()
    const one = await openTab(idb, api, shared)
    const two = await openTab(idb, api, shared)
    await Promise.all([one.runtime.run('launch'), two.runtime.run('launch')])
    // Five songs plus arrangements and a setlist in pages of four: three pages, once.
    expect(snapshotRequests(api)).toBe(3)
    await eventually(
      () => [one.state.library, two.state.library],
      (libraries) => libraries.every((library) => library === 'complete'),
    )
    close(one, two)
  })
})

describe('switching away from a songbook whose unsynced edits can’t be counted (MR A1)', () => {
  async function aliceSeesBob(): Promise<{ tab: Tab; api: FakeApi }> {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const tab = await openTab(idb, api)
    await tab.runtime.run('launch')
    api.signedIn = BOB
    await tab.runtime.run('try-again')
    expect(tab.state.mismatch).toEqual({ email: BOB.email, userId: BOB.id })
    expect(tab.runtime.library?.state).toBe('open')
    return { tab, api }
  }

  it('a closed outgoing songbook defers the switch; nothing activates and the registry stays open', async () => {
    const { tab } = await aliceSeesBob()
    tab.runtime.library?.markUnavailable()
    expect(await tab.runtime.switchAccount(BOB.id, 0)).toBe('unreadable')
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect((await readActiveProfile(must(tab.registry.db)))?.userId).toBe(ALICE.id)
    expect(tab.registry.state).toBe('open')
    close(tab)
  })

  it('a count that fails on an open songbook defers the switch and marks only that songbook', async () => {
    const { tab } = await aliceSeesBob()
    const library = must(tab.runtime.library)
    // The count itself fails while the handle stays open.
    const outbox = libraryTables(must(library.db)).outbox
    Object.defineProperty(outbox, 'count', {
      value: () => Promise.reject(new DOMException('read failed', 'UnknownError')),
    })
    expect(await tab.runtime.switchAccount(BOB.id, 0)).toBe('unreadable')
    expect(library.state).toBe('unavailable')
    expect(tab.registry.state).toBe('open')
    expect((await readActiveProfile(must(tab.registry.db)))?.userId).toBe(ALICE.id)
    close(tab)
  })

  it('consent names the songbook that was open: another one open by now switches nothing', async () => {
    const { tab } = await aliceSeesBob()
    expect(await tab.runtime.switchAccount(BOB.id, 0, CAROL.id)).toBe('not-switched')
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    close(tab)
  })

  it('consent names the songbook too: a different library under the same account switches nothing', async () => {
    const { tab } = await aliceSeesBob()
    expect(await tab.runtime.switchAccount(BOB.id, 0, ALICE.id, 'another-library')).toBe(
      'not-switched',
    )
    expect(tab.state.profile?.userId).toBe(ALICE.id)
    expect((await readActiveProfile(must(tab.registry.db)))?.userId).toBe(ALICE.id)
    close(tab)
  })

  it('a readable count that matches what was shown still switches', async () => {
    const { tab } = await aliceSeesBob()
    expect(await tab.runtime.switchAccount(BOB.id, 0, ALICE.id)).toBe('switched')
    expect(tab.state.profile?.userId).toBe(BOB.id)
    close(tab)
  })

  it('a run aborted while waiting for LOCK_NAME (alabaster-enrollment) never drains, calls refresh, or supersedes a newer refresh (Milestone D AM12)', async () => {
    const idb = freshIndexedDb()
    const api = fakeApi()
    const registry = createDeviceRegistry(idb.deps)
    await registry.open()
    let releaseLock!: () => void
    let markLockEntered!: () => void
    const lockEntered = new Promise<void>((resolve) => {
      markLockEntered = resolve
    })
    let heldFirst = false
    let refreshCalls = 0
    const queuedLocks = {
      async request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
        if (!heldFirst) {
          heldFirst = true
          markLockEntered()
          await new Promise<void>((resolve) => {
            releaseLock = resolve
          })
        }
        return callback()
      },
    }
    const state = freshState()
    const runtime = new AccountRuntime({
      state,
      registry,
      indexedDb: idb.deps,
      http: api.http,
      label: 'Mac',
      online: () => true,
      navigate: () => undefined,
      locks: queuedLocks,
    })
    const origRefresh = runtime.refresh.bind(runtime)
    runtime.refresh = async () => {
      refreshCalls += 1
      return origRefresh()
    }
    const runPromise = runtime.run('launch')
    await lockEntered
    // Abort via suspend() while run('launch') is blocked on LOCK_NAME (alabaster-enrollment).
    runtime.suspend()
    releaseLock()
    await runPromise
    expect(refreshCalls).toBe(0)
    expect(api.requests).toEqual([])
    runtime.stop()
    registry.dispose()
  })
})

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}
