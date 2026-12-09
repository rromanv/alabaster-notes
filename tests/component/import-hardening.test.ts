import { flushPromises } from '@vue/test-utils'
import { nextTick, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { t } from '@/copy/en'
import { libraryTables } from '@/db/records'
import { batchFiles, batchZipFiles } from '@/export/batch'
import { zipFile } from '@/export/download'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

const faults = vi.hoisted(() => ({
  importHeld: null as null | Promise<unknown>,
  beforeImport: null as null | (() => Promise<void>),
  importCalls: 0,
}))

vi.mock('@/db/library/operations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/library/operations')>()
  return {
    ...actual,
    importBatch: async (...args: Parameters<typeof actual.importBatch>) => {
      faults.importCalls += 1
      const held = faults.importHeld
      if (held !== null) {
        faults.importHeld = null
        await held
      }
      const before = faults.beforeImport
      if (before !== null) {
        faults.beforeImport = null
        await before()
      }
      return actual.importBatch(...args)
    },
  }
})

let app: LibraryApp | null = null

afterEach(() => {
  vi.restoreAllMocks()
  app?.close()
  app = null
  faults.importHeld = null
  faults.beforeImport = null
  faults.importCalls = 0
  document.body.innerHTML = ''
})

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing')
  return value
}

function tables() {
  return libraryTables(must(app?.library.access()?.library()?.db))
}

function buttonNamed(name: string): HTMLButtonElement {
  return must(
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent.trim() === name,
    ),
  )
}

async function reviewPaste(text: string): Promise<void> {
  const current = must(app)
  await current.wrapper.get('[data-testid="import-paste"]').setValue(text)
  buttonNamed(t('action.reviewPaste')).click()
  await current.settle()
}

async function heldFile(name: string, text: string): Promise<{ file: File; finish: () => void }> {
  const file = new File([text], name, { type: 'text/plain' })
  const bytes = await file.arrayBuffer()
  let finish = () => {}
  const ready = new Promise<ArrayBuffer>((resolve) => {
    finish = () => {
      resolve(bytes)
    }
  })
  Object.defineProperty(file, 'arrayBuffer', { value: () => ready })
  return { file, finish }
}

function heldZipFile(name: string, bytes: ArrayBuffer): { file: File; finish: () => void } {
  const file = new File([bytes], name, { type: 'application/zip' })
  let finish = () => {}
  const ready = new Promise<ArrayBuffer>((resolve) => {
    finish = () => {
      resolve(bytes)
    }
  })
  Object.defineProperty(file, 'arrayBuffer', { value: () => ready })
  return { file, finish }
}

/** Writes an unrelated touch to Song 1 and waits for Dexie's liveQuery + Vue watcher to observe it. */
async function churnSongbook(current: LibraryApp): Promise<void> {
  const existing = must(await tables().songs.get(songId(1)))
  const seen = new Promise<void>((resolve) => {
    const stop = watch(
      () => current.library.lists,
      () => {
        stop()
        resolve()
      },
    )
  })
  await tables().songs.put({ ...existing, updatedAt: existing.updatedAt + 1 })
  await seen
  await nextTick()
}

async function storeElsewhere(source: string, suffix = '8'): Promise<void> {
  const existing = must((await tables().arrangements.toArray())[0])
  await tables().arrangements.put({
    ...existing,
    id: `${existing.id.slice(0, -1)}${suffix}`,
    source,
  })
}

describe('issue #11: bounded fresh songbook check under continuous library.lists churn', () => {
  it('resolves Import in bounded reads when library.lists keeps changing mid-read', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz')

    const read = current.library.songsNow.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await read()
      // Simulate another sync page arriving while every read is in flight.
      await churnSongbook(current)
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()

    expect(calls).toBe(3)
    expect((await tables().songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Luz',
      'Song 1',
    ])
    expect(current.wrapper.get('[data-testid="import-done"]').text()).toContain(
      t('import.done.one'),
    )
    const fieldsets = document.querySelectorAll('[data-testid="import-view"] > fieldset')
    expect([...fieldsets].some((fieldset) => fieldset.hasAttribute('disabled'))).toBe(false)
  })

  it('still catches a duplicate saved after the bounded pre-write check inside importBatch', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    const text = '{title: Luz}\n[G]Luz'
    await reviewPaste(text)

    const read = current.library.songsNow.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await read()
      if (calls <= 6) await churnSongbook(current)
      return rows
    })
    faults.beforeImport = () => storeElsewhere(text)

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()

    // 3 bounded pre-write reads + 3 bounded post-changed refresh reads.
    expect(calls).toBe(6)
    expect(await tables().songs.count()).toBe(1)
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
    expect(current.wrapper.text()).toContain(t('import.rechecked'))
  })

  it('publishes the latest completed read when hitting the reread bound so duplicates stop before importBatch', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    const text = '{title: Luz}\n[G]Luz'
    await reviewPaste(text)

    const read = current.library.songsNow.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      if (calls === 3) {
        // Matching chart lands before the final bounded read begins, and churn still continues mid-read.
        await storeElsewhere(text)
      }
      const rows = await read()
      await churnSongbook(current)
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()

    expect(calls).toBe(3)
    expect(faults.importCalls).toBe(0)
    expect(await tables().songs.count()).toBe(1)
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
    expect(current.wrapper.text()).toContain(t('import.rechecked'))
  })
})

describe('issue #12: unfreeze remaining cards before the post-write songbook re-read finishes', () => {
  it('makes remaining cards editable immediately after importBatch, preserves user choices, and updates untouched duplicates when the background read lands', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    const luzText = '{title: Luz}\n[G]Luz de la mañana'
    await reviewPaste(luzText)

    const tarde = await heldFile('tarde.chordpro', '{title: Tarde}\n[D]Tarde')
    const luzCopy = await heldFile('luz-copy.chordpro', luzText)
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', {
      value: [tarde.file, luzCopy.file],
      configurable: true,
    })
    void input.trigger('change')

    let finishWrite = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()

    tarde.finish()
    luzCopy.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(3)
    })

    // Hold the post-write background refresh read once importBatch completes.
    const read = current.library.songsNow.bind(current.library)
    let postWriteCalls = 0
    let releasePostWrite = () => {}
    const postWriteHeld = new Promise<void>((resolve) => {
      releasePostWrite = resolve
    })
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      postWriteCalls += 1
      if (postWriteCalls === 1) await postWriteHeld
      return read()
    })

    finishWrite()
    await vi.waitFor(() => {
      expect(current.wrapper.find('[data-testid="import-done"]').exists()).toBe(true)
      expect(postWriteCalls).toBe(1)
    })
    await nextTick()

    // While the post-write read is still pending, remaining cards are already unfrozen and editable.
    const fieldsets = document.querySelectorAll('[data-testid="import-view"] > fieldset')
    expect(fieldsets).toHaveLength(2)
    expect([...fieldsets].some((fieldset) => fieldset.hasAttribute('disabled'))).toBe(false)
    expect(
      current.wrapper.get('[data-testid="import-commit"]').attributes('aria-busy'),
    ).toBeUndefined()

    const cards = current.wrapper.findAll('[data-testid="import-card"]')
    expect(cards).toHaveLength(2)
    const tardeCard = must(cards.find((card) => card.text().includes('tarde.chordpro')))
    const dupCard = must(cards.find((card) => card.text().includes('luz-copy.chordpro')))
    // The delayed post-write read hasn't resolved yet, so the untouched copy hasn't flipped to Skip yet.
    expect(dupCard.attributes('data-choice')).toBe('new')

    // Edit the remaining card's title and pick an explicit choice + target while the read is still held.
    await tardeCard.get('[data-testid="import-title"]').setValue('Tarde Editada')
    const arrangementRadio = must(
      tardeCard
        .findAll('label')
        .find((label) => label.text().includes(t('import.choice.arrangement'))),
    ).get('input')
    await arrangementRadio.setValue(true)
    await nextTick()
    const targetSelect = tardeCard.get<HTMLSelectElement>('[data-testid="import-target"]')
    await targetSelect.setValue(`song:${songId(1)}`)
    await nextTick()
    expect(tardeCard.attributes('data-choice')).toBe('arrangement')

    // Now release the delayed background refresh and let it settle.
    releasePostWrite()
    await current.settle()

    const afterCards = current.wrapper.findAll('[data-testid="import-card"]')
    const afterTarde = must(afterCards.find((card) => card.text().includes('tarde.chordpro')))
    const afterDup = must(afterCards.find((card) => card.text().includes('luz-copy.chordpro')))

    // User edits, choice, and target survived the background refresh.
    expect(afterTarde.get<HTMLInputElement>('[data-testid="import-title"]').element.value).toBe(
      'Tarde Editada',
    )
    expect(afterTarde.attributes('data-choice')).toBe('arrangement')
    expect(afterTarde.get<HTMLSelectElement>('[data-testid="import-target"]').element.value).toBe(
      `song:${songId(1)}`,
    )
    // Untouched duplicate card was updated by the background refresh.
    expect(afterDup.text()).toContain(t('import.sameChart'))
    expect(afterDup.attributes('data-choice')).toBe('skip')
  })

  it('safely handles pressing Import again or Clear List while the post-write background refresh is still in flight', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app
    const text = '{title: Luz}\n[G]Luz'
    await reviewPaste(text)

    const dup = await heldFile('luz-dup.chordpro', text)
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [dup.file], configurable: true })
    void input.trigger('change')

    let finishWrite = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    dup.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(2)
    })

    const read = current.library.songsNow.bind(current.library)
    let postWriteCalls = 0
    let releasePostWrite = () => {}
    const postWriteHeld = new Promise<void>((resolve) => {
      releasePostWrite = resolve
    })
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      postWriteCalls += 1
      if (postWriteCalls === 1) await postWriteHeld
      return read()
    })

    finishWrite()
    await vi.waitFor(() => {
      expect(postWriteCalls).toBe(1)
    })
    await nextTick()

    // Pressing Import again before the background refresh finishes must still catch the duplicate.
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    releasePostWrite()
    await current.settle()

    expect(await tables().songs.count()).toBe(2)
    expect(current.wrapper.text()).toContain(t('import.rechecked'))
    const dupCard = current.wrapper.get('[data-testid="import-card"]')
    expect(dupCard.text()).toContain(t('import.sameChart'))
    expect(dupCard.attributes('data-choice')).toBe('skip')

    // Now test Clear List while a delayed post-write refresh is in flight.
    await current.wrapper.get('[data-testid="import-clear-all"]').trigger('click')
    await current.settle()
    vi.restoreAllMocks()

    await reviewPaste('{title: Alba}\n[C]Alba')
    const late = await heldFile('solo.chordpro', '{title: Solo}\n[E]Solo')
    Object.defineProperty(input.element, 'files', { value: [late.file], configurable: true })
    void input.trigger('change')
    let finishWrite2 = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite2 = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    late.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(2)
    })

    const read2 = current.library.songsNow.bind(current.library)
    let postWriteCalls2 = 0
    let releasePostWrite2 = () => {}
    const postWriteHeld2 = new Promise<void>((resolve) => {
      releasePostWrite2 = resolve
    })
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      postWriteCalls2 += 1
      if (postWriteCalls2 === 1) await postWriteHeld2
      return read2()
    })

    finishWrite2()
    await vi.waitFor(() => {
      expect(postWriteCalls2).toBe(1)
    })
    await nextTick()

    await current.wrapper.get('[data-testid="import-clear-all"]').trigger('click')
    await nextTick()
    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(0)

    releasePostWrite2()
    await current.settle()
    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(0)
  })

  it('preserves user choices on a manifest-grouped remaining card while re-evaluating untouched group mates after delayed post-write refresh', async () => {
    app = await libraryApp([], '/import')
    const current = app
    const origSource = '{title: Grace}\n[G]Verse 1'
    await reviewPaste(origSource)

    const exported = await batchFiles(
      [{ id: '1', title: 'Grace' }],
      [
        { songId: '1', name: 'Original', source: origSource },
        { songId: '1', name: 'Bridge', source: '{title: Grace}\n[A]Bridge' },
      ],
      'chordpro',
      'Untitled',
    )
    const prepared = await zipFile('grace.zip', batchZipFiles(exported))
    const zipBytes = await prepared.blob.arrayBuffer()
    const lateZip = heldZipFile('grace.zip', zipBytes)

    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [lateZip.file], configurable: true })
    void input.trigger('change')

    let finishWrite = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    lateZip.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(3)
    })

    const read = current.library.songsNow.bind(current.library)
    let postWriteCalls = 0
    let releasePostWrite = () => {}
    const postWriteHeld = new Promise<void>((resolve) => {
      releasePostWrite = resolve
    })
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      postWriteCalls += 1
      if (postWriteCalls === 1) await postWriteHeld
      return read()
    })

    finishWrite()
    await vi.waitFor(() => {
      expect(postWriteCalls).toBe(1)
    })
    await nextTick()

    const cards = current.wrapper.findAll('[data-testid="import-card"]')
    expect(cards).toHaveLength(2)
    // User explicitly sets Bridge to Skip while the background post-write read is still held.
    const bridgeCard = must(cards.find((card) => card.text().includes('Bridge')))
    const bridgeSkip = must(
      bridgeCard.findAll('label').find((label) => label.text().includes(t('import.choice.skip'))),
    ).get('input')
    await bridgeSkip.setValue(true)
    await nextTick()

    releasePostWrite()
    await current.settle()

    const afterCards = current.wrapper.findAll('[data-testid="import-card"]')
    const afterOrig = must(afterCards.find((card) => card.text().includes('Original')))
    const afterBridge = must(afterCards.find((card) => card.text().includes('Bridge')))
    expect(afterOrig.text()).toContain(t('import.sameChart'))
    expect(afterOrig.attributes('data-choice')).toBe('skip')
    expect(afterBridge.attributes('data-choice')).toBe('skip')
    expect(afterBridge.find('[data-testid="import-auto-linked"]').exists()).toBe(false)
  })
})

describe('issue #16: mutation-killing coverage for ImportView guards', () => {
  it('never publishes a stale readIndex snapshot when an invalidation lands mid-read', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    await reviewPaste('[G]Luz')

    const card = () => current.wrapper.get('[data-testid="import-card"]')
    expect(card().text()).toContain(t('import.sameChart'))
    expect(card().attributes('data-choice')).toBe('skip')

    const origSongs = current.library.songsNow.bind(current.library)
    const origArrangements = current.library.arrangementsOf.bind(current.library)
    let songCalls = 0
    let arrangementCalls = 0
    let releaseArr1 = () => {}
    const holdArr1 = new Promise<void>((resolve) => {
      releaseArr1 = resolve
    })
    let releaseSongs2 = () => {}
    const holdSongs2 = new Promise<void>((resolve) => {
      releaseSongs2 = resolve
    })

    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      songCalls += 1
      if (songCalls === 2) await holdSongs2
      return origSongs()
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      arrangementCalls += 1
      const rows = await origArrangements(ids)
      if (arrangementCalls === 1) await holdArr1
      return rows
    })

    // 1. Delete Song 1 -> Read #1 runs songsNow() = [], then blocks inside arrangementsOf([]).
    const originalSong = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...originalSong, deletedAt: Date.now() })
    await vi.waitFor(() => {
      expect(arrangementCalls).toBe(1)
    })

    // 2. Restore Song 1 while Read #1 is still in flight -> library.lists updates -> invalidations++.
    const prevLists = current.library.lists
    await tables().songs.put({
      ...originalSong,
      deletedAt: null,
      updatedAt: originalSong.updatedAt + 2,
    })
    await vi.waitFor(() => {
      expect(current.library.lists).not.toBe(prevLists)
      expect(current.library.songsById.has(songId(1))).toBe(true)
    })
    await nextTick()

    // 3. Let stale Read #1 complete while Read #2 is held in songsNow().
    releaseArr1()
    await vi.waitFor(() => {
      expect(songCalls).toBe(2)
    })
    await flushPromises()
    await nextTick()

    // Stale Read #1 ([]) must NOT have been published to index.value while Read #2 is still running.
    expect(card().text()).toContain(t('import.sameChart'))

    releaseSongs2()
    await current.settle()
    expect(card().text()).toContain(t('import.sameChart'))
    expect(card().attributes('data-choice')).toBe('skip')
  })

  it('filters out a late card pushed into candidates before itemsOf(shown) runs', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz')

    const read = current.library.songsNow.bind(current.library)
    let calls = 0
    let releaseRead1 = () => {}
    const holdRead1 = new Promise<void>((resolve) => {
      releaseRead1 = resolve
    })
    let releaseRead4 = () => {}
    const holdRead4 = new Promise<void>((resolve) => {
      releaseRead4 = resolve
    })

    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      if (calls === 1) await holdRead1
      if (calls === 4) await holdRead4
      const rows = await read()
      if (calls <= 3) await churnSongbook(current)
      return rows
    })

    // Start Read #1 (held) via a songbook change.
    const existing = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...existing, updatedAt: existing.updatedAt + 1 })
    await vi.waitFor(() => {
      expect(calls).toBe(1)
    })

    // A late file arrives and awaits Read #1 (it will hit MAX_INDEX_READS on Read #3 and push its card).
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    const late = new File(['{title: Tarde}\n[D]Tarde'], 'tarde.chordpro', { type: 'text/plain' })
    const bytes = await late.arrayBuffer()
    Object.defineProperty(late, 'arrayBuffer', { value: () => Promise.resolve(bytes) })
    Object.defineProperty(input.element, 'files', { value: [late], configurable: true })
    void input.trigger('change')
    await flushPromises()

    // Press Import while Read #1 is still held: runImport snapshots `shown` (Luz only) and needs Reads #2..#4.
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()

    // Release Read #1: Reads #1..#3 complete -> late card is pushed into candidates while runImport waits on Read #4!
    releaseRead1()
    await vi.waitFor(() => {
      expect(calls).toBe(4)
      expect(current.wrapper.text()).toContain('tarde.chordpro')
    })

    // Release Read #4: runImport calls itemsOf(shown) while candidates ALREADY contains [Luz, tarde.chordpro].
    releaseRead4()
    await current.settle()

    expect((await tables().songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Luz',
      'Song 1',
    ])
    expect(current.wrapper.text()).toContain('tarde.chordpro')
  })

  it('invalidates the cached index on library.lists changes even when no cards are on screen', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app

    // Populate the cached index, then clear all cards so candidates.length === 0.
    await reviewPaste('{title: Warm}\n[G]Warm')
    await current.wrapper.get('[data-testid="import-clear-all"]').trigger('click')
    await current.settle()
    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(0)

    // Another window adds a new song + chart while no cards are on screen.
    const laterSource = '{title: Later}\n[D]Later'
    const existingSong = must(await tables().songs.get(songId(1)))
    const existingArr = must((await tables().arrangements.toArray())[0])
    const prevLists = current.library.lists
    const newSongId = songId(2)
    await tables().songs.put({ ...existingSong, id: newSongId, title: 'Later' })
    await tables().arrangements.put({
      ...existingArr,
      id: `${existingArr.id.slice(0, -1)}9`,
      songId: newSongId,
      source: laterSource,
    })
    await vi.waitFor(() => {
      expect(current.library.lists).not.toBe(prevLists)
      expect(current.library.songsById.has(newSongId)).toBe(true)
    })
    await nextTick()

    // Pasting the chart must immediately detect the duplicate instead of reusing the stale cached index.
    await reviewPaste(laterSource)
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
  })
})
