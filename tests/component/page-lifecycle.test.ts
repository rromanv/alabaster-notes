import { Dexie } from 'dexie'
import { afterEach, describe, expect, it } from 'vitest'

import { createDeviceRegistry } from '@/db/device-db'
import { DEVICE_DB_NAME } from '@/db/names'
import type { DatabaseState, ManagedDatabase } from '@/db/open'
import { bindPageLifecycle } from '@/db/page-lifecycle'
import { DEVICE_SCHEMA } from '@/db/schema/device'
import type { SchemaVersion } from '@/db/schema/types'

import { eventually, freshIndexedDb, type TestIndexedDb } from '../support/idb'
import { openWithSchemaForTest } from '../support/library-db'

/**
 * Page-lifecycle handling (PLAN.md §17 A4). Dexie registered its own pagehide
 * listener when its module loaded (before ours); `Dexie.disableBfCache` makes it a
 * no-op, so the app's capture listeners are the only code closing connections.
 */
function pageTransition(type: 'pagehide' | 'pageshow', persisted: boolean): Event {
  return Object.assign(new Event(type), { persisted })
}

let idb: TestIndexedDb | undefined
let registry: ManagedDatabase | undefined
let unbind: (() => void) | undefined

afterEach(() => {
  unbind?.()
  registry?.dispose()
  expect(idb?.deleteCalls ?? []).toEqual([])
})

async function openRegistry(): Promise<{
  db: ManagedDatabase
  states: DatabaseState[]
  fake: TestIndexedDb
}> {
  const fake = freshIndexedDb()
  idb = fake
  const db = createDeviceRegistry(fake.deps)
  registry = db
  const states: DatabaseState[] = []
  db.subscribe((state) => states.push(state))
  expect(await db.open()).toBe('open')
  unbind = bindPageLifecycle(window, [db])
  return { db, states, fake }
}

describe('back/forward cache', () => {
  it('turns off Dexie’s own bfcache handling (the app’s capture listeners own it)', async () => {
    // Importing the factory sets the flag; assert it directly, since the app's capture
    // listener would otherwise mask Dexie's handler in the tests below.
    await import('@/db/factory')
    expect(Dexie.disableBfCache).toBe(true)
  })

  it('suspends on a persisted pagehide without reopening or reconnecting', async () => {
    const { db, states } = await openRegistry()
    window.dispatchEvent(pageTransition('pagehide', true))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(db.state).toBe('suspended')
    // Dexie's own listener stayed a no-op: no unexpected close, so no reconnecting.
    expect(states).toEqual(['open', 'suspended'])
    expect(db.nativeOpenCount).toBe(1)
  })

  it('ignores a non-persisted pagehide', async () => {
    const { db } = await openRegistry()
    window.dispatchEvent(pageTransition('pagehide', false))
    expect(db.state).toBe('open')
  })

  it('re-runs the protocol on a persisted pageshow', async () => {
    const { db } = await openRegistry()
    window.dispatchEvent(pageTransition('pagehide', true))
    window.dispatchEvent(pageTransition('pageshow', true))
    await eventually(
      () => db.state,
      (state) => state === 'open',
    )
    expect(db.nativeOpenCount).toBe(2)
  })

  it('reads newer-version on pageshow if another connection upgraded meanwhile', async () => {
    const { db, fake } = await openRegistry()
    window.dispatchEvent(pageTransition('pagehide', true))
    const v2: readonly SchemaVersion[] = [
      ...DEVICE_SCHEMA,
      { version: 2, stores: { ...(DEVICE_SCHEMA[0]?.stores ?? {}), futureOnly: 'id' } },
    ]
    const newer = await openWithSchemaForTest(DEVICE_DB_NAME, v2, fake.deps)
    newer.close()
    window.dispatchEvent(pageTransition('pageshow', true))
    await eventually(
      () => db.state,
      (state) => state === 'newer-version',
    )
    expect(db.nativeOpenCount).toBe(1)
  })
})
