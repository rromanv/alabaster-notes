import { describe, expect, it } from 'vitest'

import { addArrangementFrom, saveChart, type WriteDeps } from '@/db/library/operations'
import { readPreference, writePreference } from '@/db/library/preferences'
import { localRevOf } from '@/db/library/records'
import { deviceTables, libraryTables } from '@/db/records'

import { LIMITS } from '../../../src/shared/limits'
import { CAROL, sampleItems } from '../../support/fake-api'
import { enrolledLibrary, profileFor } from '../../support/library-session'

/** The chart editor's writes and device preferences (B3 PLAN.md §9.1, §6.4, §18 AM7). */
const SONG = '50000000-0000-4000-8000-000000000001'
const ARRANGEMENT = '60000000-0000-4000-8000-000000000001'
const SONG_2 = '50000000-0000-4000-8000-000000000002'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}

let counter = 0
const ids = () => `91000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`

async function setup() {
  const library = await enrolledLibrary(sampleItems(2))
  const { access, handle } = await library.connection()
  const db = must(handle.db)
  const deps: WriteDeps = { access, session: library.session, now: () => 7000, newId: ids }
  return { library, handle, deps, tables: libraryTables(db) }
}

describe('saveChart', () => {
  it('writes the text at the revision the editor saw, and returns the stored localRev', async () => {
    const { deps, tables, library } = await setup()
    const before = must(await tables.arrangements.get(ARRANGEMENT))
    const rev = localRevOf(before)
    const result = await saveChart(deps, {
      songId: SONG,
      target: { kind: 'arrangement', id: ARRANGEMENT, rev },
      source: '[G]Grace\r\n[C]amazing',
    })
    expect(result).toEqual({ kind: 'ok', value: { arrangementId: ARRANGEMENT, rev: rev + 1 } })
    const after = must(await tables.arrangements.get(ARRANGEMENT))
    expect(after.source).toBe('[G]Grace\r\n[C]amazing')
    expect(localRevOf(after)).toBe(rev + 1)
    // The song is touched (lists and search see the change); its fields are not.
    const song = must(await tables.songs.get(SONG))
    expect(song.touchRev).toBeGreaterThan(0)
    expect(song.title).toBe('Canción de Ñandú')
    library.close()
  })

  it('refuses an old revision, so another window’s chart is never overwritten (EDT-08)', async () => {
    const { deps, tables, library } = await setup()
    const rev = localRevOf(must(await tables.arrangements.get(ARRANGEMENT)))
    const target = { kind: 'arrangement' as const, id: ARRANGEMENT, rev }
    expect((await saveChart(deps, { songId: SONG, target, source: 'one' })).kind).toBe('ok')
    expect((await saveChart(deps, { songId: SONG, target, source: 'two' })).kind).toBe('changed')
    expect(must(await tables.arrangements.get(ARRANGEMENT)).source).toBe('one')
    library.close()
  })

  it('writes nothing for unchanged text and returns the same revision', async () => {
    const { deps, tables, library } = await setup()
    const before = must(await tables.arrangements.get(ARRANGEMENT))
    const outbox = await tables.outbox.count()
    const result = await saveChart(deps, {
      songId: SONG,
      target: { kind: 'arrangement', id: ARRANGEMENT, rev: localRevOf(before) },
      source: before.source,
    })
    expect(result).toEqual({
      kind: 'ok',
      value: { arrangementId: ARRANGEMENT, rev: localRevOf(before) },
    })
    expect(await tables.outbox.count()).toBe(outbox)
    library.close()
  })

  it('refuses a chart longer than the limit', async () => {
    const { deps, tables, library } = await setup()
    const rev = localRevOf(must(await tables.arrangements.get(ARRANGEMENT)))
    const result = await saveChart(deps, {
      songId: SONG,
      target: { kind: 'arrangement', id: ARRANGEMENT, rev },
      source: 'x'.repeat(LIMITS.chartSource + 1),
    })
    expect(result.kind).toBe('invalid')
    library.close()
  })

  it('keeps one pending outbox entry however many times it saves', async () => {
    const { deps, tables, library } = await setup()
    let rev = localRevOf(must(await tables.arrangements.get(ARRANGEMENT)))
    const before = await tables.outbox.count()
    for (let step = 0; step < 10; step += 1) {
      const result = await saveChart(deps, {
        songId: SONG,
        target: { kind: 'arrangement', id: ARRANGEMENT, rev },
        source: `[G]Grace ${step}`,
      })
      if (result.kind !== 'ok') throw new Error(result.kind)
      rev = result.value.rev
    }
    const entries = (await tables.outbox.toArray()).filter(
      (entry) => entry.entityId === ARRANGEMENT,
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]?.status).toBe('pending')
    // The song's own entry (from the touch) is coalesced the same way.
    expect(await tables.outbox.count()).toBeLessThanOrEqual(before + 2)
    library.close()
  })

  it('writes a song’s first chart, only while it still has none', async () => {
    const { deps, tables, library } = await setup()
    await tables.arrangements.where('songId').equals(SONG_2).modify({ deletedAt: 1 })
    const first = await saveChart(deps, {
      songId: SONG_2,
      target: { kind: 'first', name: 'Original' },
      source: '{title: Song 2}\n[G]x',
    })
    if (first.kind !== 'ok') throw new Error(first.kind)
    expect(first.value.rev).toBe(
      localRevOf(must(await tables.arrangements.get(first.value.arrangementId))),
    )
    const again = await saveChart(deps, {
      songId: SONG_2,
      target: { kind: 'first', name: 'Original' },
      source: 'another',
    })
    expect(again.kind).toBe('changed')
    library.close()
  })

  it('says why a songbook can’t be written: closed or switched (§18 AM7)', async () => {
    const { deps, handle, library } = await setup()
    const target = { kind: 'arrangement' as const, id: ARRANGEMENT, rev: 0 }
    // A back/forward-cache suspend closes the handle while this account is still active.
    handle.suspend()
    expect(await saveChart(deps, { songId: SONG, target, source: 'x' })).toEqual({
      kind: 'stale',
      reason: 'closed',
    })
    await profileFor(library.registry, CAROL)
    expect(await saveChart(deps, { songId: SONG, target, source: 'x' })).toEqual({
      kind: 'stale',
      reason: 'switched',
    })
    library.close()
  })

  it('reads a registry it can’t open, or none at all, as closed, not switched (§18 AM7)', async () => {
    const { deps, library } = await setup()
    const target = { kind: 'arrangement' as const, id: ARRANGEMENT, rev: 0 }
    const stale = { kind: 'stale', reason: 'closed' }
    // An open registry whose read fails (Sol, Opus R2).
    deviceTables(must(library.registry.db)).deviceState.hook('reading', () => {
      throw new Error('registry read failed')
    })
    expect(await saveChart(deps, { songId: SONG, target, source: 'x' })).toEqual(stale)
    const none = { ...deps, access: { ...deps.access, registry: () => null } }
    expect(await saveChart(none, { songId: SONG, target, source: 'x' })).toEqual(stale)
    library.close()
  })

  it('reads another library’s database as switched (§18 AM7)', async () => {
    const { deps, library } = await setup()
    const target = { kind: 'arrangement' as const, id: ARRANGEMENT, rev: 0 }
    // The registry names this session active, but the open database is another library's.
    const other = { ...deps, session: { userId: CAROL.id, libraryId: CAROL.library } }
    await profileFor(library.registry, CAROL)
    expect(await saveChart(other, { songId: SONG, target, source: 'x' })).toEqual({
      kind: 'stale',
      reason: 'switched',
    })
    library.close()
  })
})

describe('addArrangementFrom', () => {
  it('saves the editor’s text as a new arrangement with a name of up to 120 units', async () => {
    const { deps, tables, library } = await setup()
    const name = 'N'.repeat(LIMITS.arrangementName)
    const result = await addArrangementFrom(deps, { songId: SONG, name, source: 'mine' })
    if (result.kind !== 'ok') throw new Error(result.kind)
    const created = must(await tables.arrangements.get(result.value.arrangementId))
    expect(created).toMatchObject({ songId: SONG, name, source: 'mine' })
    expect(localRevOf(created)).toBe(result.value.rev)
    // The other arrangement is unchanged.
    expect(must(await tables.arrangements.get(ARRANGEMENT)).source).toBe('[G]Grace')
    library.close()
  })
})

describe('device preferences (MUS-07)', () => {
  it('are written per library, read back checked, and never queued for sync', async () => {
    const { deps, tables, library } = await setup()
    const db = must((await library.connection()).handle.db)
    expect(await readPreference(db, library.session.libraryId, 'instrument')).toBe('guitar')
    const outbox = await tables.outbox.count()
    expect((await writePreference(deps.access, deps.session, 'instrument', 'piano')).kind).toBe(
      'ok',
    )
    expect(await readPreference(db, library.session.libraryId, 'instrument')).toBe('piano')
    expect(await tables.outbox.count()).toBe(outbox)
    // An invalid stored value reads as the default; another library's never applies.
    await tables.preferences.put({
      key: 'editor.mode',
      libraryId: library.session.libraryId,
      value: 'wysiwyg',
      updatedAt: 1,
    })
    expect(await readPreference(db, library.session.libraryId, 'editor.mode')).toBe('visual')
    expect(await readPreference(db, 'another-library', 'instrument')).toBe('guitar')
    library.close()
  })

  it('are refused after another account became active', async () => {
    const { deps, library } = await setup()
    await profileFor(library.registry, CAROL)
    expect(await writePreference(deps.access, deps.session, 'editor.mode', 'source')).toEqual({
      kind: 'stale',
      reason: 'switched',
    })
    library.close()
  })
})
