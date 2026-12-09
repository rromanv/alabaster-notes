import { flushPromises } from '@vue/test-utils'
import { nextTick, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { format, t } from '@/copy/en'
import { libraryTables } from '@/db/records'
import { batchFiles, batchZipFiles } from '@/export/batch'
import { zipFile } from '@/export/download'

import { BOB } from '../support/fake-api'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

const faults = vi.hoisted(() => ({
  importHeld: null as null | Promise<unknown>,
  beforeImport: null as null | (() => Promise<void>),
  afterImport: null as null | (() => Promise<void>),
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
      const result = await actual.importBatch(...args)
      const after = faults.afterImport
      if (after !== null) {
        faults.afterImport = null
        await after()
      }
      return result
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
  faults.afterImport = null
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

async function nextListsUpdate(current: LibraryApp): Promise<void> {
  await new Promise<void>((resolve) => {
    const stop = watch(
      () => current.library.lists,
      () => {
        stop()
        resolve()
      },
    )
  })
  await nextTick()
}

/** Writes an unrelated touch to Song 1 and waits for Dexie's liveQuery + Vue watcher to observe it. */
async function churnSongbook(current: LibraryApp): Promise<void> {
  const existing = must(await tables().songs.get(songId(1)))
  const seen = nextListsUpdate(current)
  await tables().songs.put({ ...existing, updatedAt: existing.updatedAt + 1 })
  await seen
}

async function storeElsewhere(source: string, suffix = '8', name = 'Original'): Promise<void> {
  const existing = must((await tables().arrangements.toArray())[0])
  await tables().arrangements.put({
    ...existing,
    id: `${existing.id.slice(0, -1)}${suffix}`,
    name,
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
    await vi.waitFor(() => {
      expect(current.wrapper.find('[data-testid="import-done"]').exists()).toBe(true)
    })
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
      // Churn across the 3 bounded pre-write reads and 3 bounded post-changed reads, then settle.
      if (calls <= 6) await churnSongbook(current)
      return rows
    })
    faults.beforeImport = () => storeElsewhere(text)

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })
    await current.settle()

    // 3 bounded pre-write reads + 3 bounded post-changed refresh reads + 1 background catch-up read.
    expect(calls).toBe(7)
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
        // Matching chart lands before the final bounded read begins, and churn continues mid-read.
        await storeElsewhere(text)
      }
      const rows = await read()
      if (calls <= 3) await churnSongbook(current)
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })
    await current.settle()

    // 3 bounded pre-write reads caught the duplicate; 1 post-rechecked catch-up settled the index.
    expect(calls).toBe(4)
    expect(faults.importCalls).toBe(0)
    expect(await tables().songs.count()).toBe(1)
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
  })

  it('does not discard an auto-skipped chart if sync deletes the stored copy after the final bounded read (Sol B1)', async () => {
    const luzText = '{title: Luz}\n[G]Luz'
    app = await libraryApp([song(1, { title: 'Luz' }), chart(1, 1, luzText)], '/import')
    const current = app
    await reviewPaste(luzText)
    await reviewPaste('{title: Tarde}\n[D]Tarde')

    const initialCards = current.wrapper.findAll('[data-testid="import-card"]')
    expect(initialCards.map((card) => card.attributes('data-choice'))).toEqual(['skip', 'new'])

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await origSongs()
      if (calls <= 2) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      const rows = await origArr(ids)
      if (calls === 3) {
        // After Read #3 captures Luz and its arrangement, sync deletes Luz and invalidates Read #3.
        const existing = must(await tables().songs.get(songId(1)))
        const existingArr = must((await tables().arrangements.toArray())[0])
        const seen = nextListsUpdate(current)
        await tables().arrangements.put({ ...existingArr, deletedAt: Date.now() })
        await tables().songs.put({ ...existing, deletedAt: Date.now() })
        await seen
      }
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })
    await vi.waitFor(() => {
      const cards = current.wrapper.findAll('[data-testid="import-card"]')
      expect(cards.map((card) => card.attributes('data-choice'))).toEqual(['new', 'new'])
    })

    // Neither Tarde was written nor Luz was silently discarded; background catch-up flipped Luz to New.
    expect(faults.importCalls).toBe(0)
    expect(calls).toBe(4)
    const liveSongs = (await tables().songs.toArray()).filter((row) => row.deletedAt === null)
    expect(liveSongs).toHaveLength(0)
    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(2)
  })

  it('does not split a charts.json group with removedGroupEvidence if sync adds the removed member after the final bounded read (Sol B2)', async () => {
    const origSource = '{title: Grace}\n[G]Verse 1'
    const bridgeSource = '{title: Grace}\n[A]Bridge'
    app = await libraryApp(
      [song(1, { title: 'Grace' }), chart(1, 1, '{title: Grace}\n[C]Intro', 'Intro')],
      '/import',
    )
    const current = app

    const exported = await batchFiles(
      [{ id: '1', title: 'Grace' }],
      [
        { songId: '1', name: 'Original', source: origSource },
        { songId: '1', name: 'Bridge', source: bridgeSource },
      ],
      'chordpro',
      'Untitled',
    )
    const prepared = await zipFile('grace.zip', batchZipFiles(exported))
    const zipBytes = await prepared.blob.arrayBuffer()
    const picked = new File([zipBytes], 'grace.zip', { type: 'application/zip' })
    Object.defineProperty(picked, 'arrayBuffer', { value: () => Promise.resolve(zipBytes) })

    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [picked], configurable: true })
    await input.trigger('change')
    await current.settle()

    // Skip Original and Remove Skipped -> removedGroupEvidence keeps Original while Bridge promotes to New.
    const cards = current.wrapper.findAll('[data-testid="import-card"]')
    const origSkip = must(
      cards[0]?.findAll('label').find((label) => label.text().includes(t('import.choice.skip'))),
    ).get('input')
    await origSkip.setValue(true)
    await current.settle()
    await current.wrapper.get('[data-testid="import-clear-skipped"]').trigger('click')
    await current.settle()

    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(1)
    expect(current.wrapper.get('[data-testid="import-card"]').attributes('data-choice')).toBe('new')

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await origSongs()
      if (calls <= 2) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      const rows = await origArr(ids)
      if (calls === 3) {
        // After Read #3 captures arrangements, sync stores Original on existing Grace and invalidates Read #3.
        await storeElsewhere(origSource, '9', 'Original')
        await churnSongbook(current)
      }
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })
    await vi.waitFor(() => {
      const card = current.wrapper.get('[data-testid="import-card"]')
      expect(card.attributes('data-choice')).toBe('arrangement')
      expect(card.get('[data-testid="import-auto-linked"]').text()).toBe(
        format('import.matchedInSongbook', { title: 'Grace' }),
      )
    })

    // No duplicate second Grace song was created, and background catch-up auto-linked Bridge to Grace.
    expect(faults.importCalls).toBe(0)
    expect(calls).toBe(4)
    expect(await tables().songs.count()).toBe(1)
  })

  it('catches up suppressed library.lists invalidations in the background after a rechecked stop (Neon B2)', async () => {
    const textA = '{title: Card A}\n[G]Card A'
    const textB = '{title: Card B}\n[D]Card B'
    app = await libraryApp([song(1), chart(1, 1, '[C]Existing')], '/import')
    const current = app
    await reviewPaste(textA)
    await reviewPaste(textB)

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      if (calls === 2) {
        // Page 1 writes Card A before Read #3 reads.
        await storeElsewhere(textA, '7')
      }
      const rows = await origSongs()
      if (calls <= 2) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      const rows = await origArr(ids)
      if (calls === 3) {
        // Final sync page writes Card B after Read #3 captured arrangements, then sync goes idle.
        await storeElsewhere(textB, '8')
        await churnSongbook(current)
      }
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })
    await vi.waitFor(() => {
      const cards = current.wrapper.findAll('[data-testid="import-card"]')
      expect(cards.map((card) => card.attributes('data-choice'))).toEqual(['skip', 'skip'])
      expect(cards.every((card) => card.text().includes(t('import.sameChart')))).toBe(true)
    })
    expect(faults.importCalls).toBe(0)
    expect(calls).toBe(4)
  })

  it('allows a brand-new charts.json group with no removed evidence or skips to import under sync churn (Opus R2 NB4)', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app

    const exported = await batchFiles(
      [{ id: '2', title: 'Fresh Anthem' }],
      [
        { songId: '2', name: 'Original', source: '{title: Fresh Anthem}\n[C]First' },
        { songId: '2', name: 'Acoustic', source: '{title: Fresh Anthem}\n[C]Second' },
      ],
      'chordpro',
      'Untitled',
    )
    const prepared = await zipFile('fresh.zip', batchZipFiles(exported))
    const zipBytes = await prepared.blob.arrayBuffer()
    const picked = new File([zipBytes], 'fresh.zip', { type: 'application/zip' })
    Object.defineProperty(picked, 'arrayBuffer', { value: () => Promise.resolve(zipBytes) })

    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [picked], configurable: true })
    await input.trigger('change')
    await current.settle()

    const read = current.library.songsNow.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await read()
      await churnSongbook(current)
      return rows
    })

    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(current.wrapper.find('[data-testid="import-done"]').exists()).toBe(true)
    })
    await current.settle()

    expect(calls).toBe(3)
    expect((await tables().songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Fresh Anthem',
      'Song 1',
    ])
    const saved = must((await tables().songs.toArray()).find((row) => row.title === 'Fresh Anthem'))
    const arrs = (await tables().arrangements.where('songId').equals(saved.id).toArray()).sort(
      (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
    )
    expect(arrs.map((a) => a.name)).toEqual(['Original', 'Acoustic'])
  })

  it('catches up in the background when a chart is added to an empty queue during final-page sync churn (Neon/Opus R2 NB1)', async () => {
    const text = '{title: Synced Last}\n[G]Synced Last'
    app = await libraryApp([song(1), chart(1, 1, '[C]Existing')], '/import')
    const current = app

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await origSongs()
      if (calls <= 2) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      const rows = await origArr(ids)
      if (calls === 3) {
        // Final sync page stores the matching chart after Read #3 captures arrangements, while queue is still empty.
        await storeElsewhere(text, '6')
        await churnSongbook(current)
      }
      return rows
    })

    await current.wrapper.get('[data-testid="import-paste"]').setValue(text)
    buttonNamed(t('action.reviewPaste')).click()
    await vi.waitFor(() => {
      const card = current.wrapper.get('[data-testid="import-card"]')
      expect(card.text()).toContain(t('import.sameChart'))
      expect(card.attributes('data-choice')).toBe('skip')
    })
    expect(calls).toBe(4)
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
    await vi.waitFor(() => {
      const afterCards = current.wrapper.findAll('[data-testid="import-card"]')
      const afterDup = must(afterCards.find((card) => card.text().includes('luz-copy.chordpro')))
      expect(afterDup.text()).toContain(t('import.sameChart'))
      expect(afterDup.attributes('data-choice')).toBe('skip')
    })

    const afterCards = current.wrapper.findAll('[data-testid="import-card"]')
    const afterTarde = must(afterCards.find((card) => card.text().includes('tarde.chordpro')))

    // User edits, choice, and target survived the background refresh.
    expect(afterTarde.get<HTMLInputElement>('[data-testid="import-title"]').element.value).toBe(
      'Tarde Editada',
    )
    expect(afterTarde.attributes('data-choice')).toBe('arrangement')
    expect(afterTarde.get<HTMLSelectElement>('[data-testid="import-target"]').element.value).toBe(
      `song:${songId(1)}`,
    )
  })

  it('triggers the post-write background refresh from commit() even when library.lists already fired while importing was true (Opus NB1)', async () => {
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
    // Wait for Dexie's liveQuery + Vue lists watch to fire BEFORE importBatch returns (while importing === true),
    // so watch(() => library.lists) skips refreshInBackground() and only commit() can schedule it.
    faults.afterImport = () => nextListsUpdate(current)

    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    dup.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(2)
    })

    finishWrite()
    await vi.waitFor(() => {
      const card = current.wrapper.get('[data-testid="import-card"]')
      expect(card.text()).toContain(t('import.sameChart'))
      expect(card.attributes('data-choice')).toBe('skip')
    })
  })

  it('safely handles pressing Import again while the post-write background refresh is still in flight', async () => {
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
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })

    expect(await tables().songs.count()).toBe(2)
    const dupCard = current.wrapper.get('[data-testid="import-card"]')
    expect(dupCard.text()).toContain(t('import.sameChart'))
    expect(dupCard.attributes('data-choice')).toBe('skip')
  })

  it('preserves user choices on a manifest-grouped card while auto-linking untouched group mates to the newly imported song (Neon NB2)', async () => {
    app = await libraryApp([], '/import')
    const current = app
    const origSource = '{title: Grace}\n[G]Verse 1'
    await reviewPaste(origSource)

    const exported = await batchFiles(
      [{ id: '1', title: 'Grace' }],
      [
        { songId: '1', name: 'Original', source: origSource },
        { songId: '1', name: 'Bridge', source: '{title: Grace}\n[A]Bridge' },
        { songId: '1', name: 'Acoustic', source: '{title: Grace}\n[D]Acoustic' },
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
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(4)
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
    expect(cards).toHaveLength(3)
    // User explicitly sets Acoustic to Skip while the background post-write read is held; Bridge stays untouched.
    const acousticCard = must(cards.find((card) => card.text().includes('Acoustic')))
    const acousticSkip = must(
      acousticCard.findAll('label').find((label) => label.text().includes(t('import.choice.skip'))),
    ).get('input')
    await acousticSkip.setValue(true)
    await nextTick()

    releasePostWrite()
    await vi.waitFor(() => {
      const afterCards = current.wrapper.findAll('[data-testid="import-card"]')
      const afterBridge = must(afterCards.find((card) => card.text().includes('Bridge')))
      expect(afterBridge.get('[data-testid="import-auto-linked"]').text()).toBe(
        format('import.matchedInSongbook', { title: 'Grace' }),
      )
    })

    const afterCards = current.wrapper.findAll('[data-testid="import-card"]')
    const afterOrig = must(afterCards.find((card) => card.text().includes('Original')))
    const afterBridge = must(afterCards.find((card) => card.text().includes('Bridge')))
    const afterAcoustic = must(afterCards.find((card) => card.text().includes('Acoustic')))
    expect(afterOrig.text()).toContain(t('import.sameChart'))
    expect(afterOrig.attributes('data-choice')).toBe('skip')
    expect(afterBridge.attributes('data-choice')).toBe('arrangement')
    expect(afterAcoustic.attributes('data-choice')).toBe('skip')
    expect(afterAcoustic.find('[data-testid="import-auto-linked"]').exists()).toBe(false)
  })

  it('retains unconfirmed automatic skips on Remove Skipped while post-write refresh is pending, still removes explicit skips, and restores deleted copies (Sol R2 B1)', async () => {
    const storedB = '{title: Song B}\n[G]Stored B'
    app = await libraryApp([song(1, { title: 'Song B' }), chart(1, 1, storedB)], '/import')
    const current = app
    await reviewPaste('{title: Chart A}\n[C]Chart A')

    const lateB = await heldFile('b.chordpro', storedB)
    const lateC = await heldFile('c.chordpro', '{title: Chart C}\n[D]Chart C')
    const lateD = await heldFile('d.chordpro', '{title: Chart D}\n[E]Chart D')
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', {
      value: [lateB.file, lateC.file, lateD.file],
      configurable: true,
    })
    void input.trigger('change')

    let finishWrite = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    lateB.finish()
    lateC.finish()
    lateD.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(4)
    })

    // Sync deletes stored Song B before Chart A's write returns, while post-write refresh is held.
    const existingB = must(await tables().songs.get(songId(1)))
    const existingBArr = must((await tables().arrangements.toArray())[0])
    await tables().arrangements.put({ ...existingBArr, deletedAt: Date.now() })
    await tables().songs.put({ ...existingB, deletedAt: Date.now() })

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

    // B is auto-skipped based on the stale pre-write check; user explicitly sets D to Skip while unlocked.
    const cardsBefore = current.wrapper.findAll('[data-testid="import-card"]')
    expect(cardsBefore).toHaveLength(3)
    const cardB = must(cardsBefore.find((card) => card.text().includes('b.chordpro')))
    const cardD = must(cardsBefore.find((card) => card.text().includes('d.chordpro')))
    expect(cardB.attributes('data-choice')).toBe('skip')
    const dSkip = must(
      cardD.findAll('label').find((label) => label.text().includes(t('import.choice.skip'))),
    ).get('input')
    await dSkip.setValue(true)
    await nextTick()

    // Click Remove Skipped while the post-write refresh is still pending:
    // explicit skip D IS removed, while unconfirmed auto-skip B MUST be retained.
    await current.wrapper.get('[data-testid="import-clear-skipped"]').trigger('click')
    await nextTick()
    const afterClear = current.wrapper.findAll('[data-testid="import-card"]')
    expect(afterClear.map((card) => card.find('h2').text())).toEqual(['b.chordpro', 'c.chordpro'])

    // Release post-write refresh: B flips to New because stored B was deleted.
    releasePostWrite()
    await vi.waitFor(() => {
      const cardsAfter = current.wrapper.findAll('[data-testid="import-card"]')
      const refreshedB = must(cardsAfter.find((card) => card.text().includes('b.chordpro')))
      expect(refreshedB.attributes('data-choice')).toBe('new')
      expect(refreshedB.text()).not.toContain(t('import.sameChart'))
    })
  })
})

describe('background refresh cancellation, coalescing, and session isolation', () => {
  it('cancels refreshInBackground without publishing a stale Read #3 when commit() takes over and Read #4 fails (Neon B1)', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    await reviewPaste('[G]Luz')
    await reviewPaste('{title: Nueva}\n[D]Nueva')

    const cards = () => current.wrapper.findAll('[data-testid="import-card"]')
    expect(cards()[0]?.text()).toContain(t('import.sameChart'))
    expect(cards()[0]?.attributes('data-choice')).toBe('skip')

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let songCalls = 0
    let arrCalls = 0
    let releaseArr3 = () => {}
    const holdArr3 = new Promise<void>((resolve) => {
      releaseArr3 = resolve
    })
    let releaseSongs4 = () => {}
    const holdSongs4 = new Promise<void>((resolve) => {
      releaseSongs4 = resolve
    })

    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      songCalls += 1
      if (songCalls === 4) {
        await holdSongs4
        throw new TypeError('read failed')
      }
      const rows = await origSongs()
      if (songCalls <= 2) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      arrCalls += 1
      const rows = await origArr(ids)
      if (arrCalls === 3) await holdArr3
      return rows
    })

    // Delete Song 1 -> refreshInBackground runs Reads #1, #2 (churned) and blocks in Read #3 with [].
    const existing = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...existing, deletedAt: Date.now() })
    await vi.waitFor(() => {
      expect(arrCalls).toBe(3)
    })

    // Press Import while Read #3 is in flight: commit() invalidates Read #3 and will run Read #4.
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()

    // Release stale Read #3 while Read #4 is held: refreshInBackground must yield without publishing [].
    releaseArr3()
    await vi.waitFor(() => {
      expect(songCalls).toBe(4)
    })
    await flushPromises()
    await nextTick()

    expect(cards()[0]?.text()).toContain(t('import.sameChart'))

    // Even when Read #4 fails, index.value must still not have been desynchronized by Read #3.
    releaseSongs4()
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.failed'))
    })
    expect(cards()[0]?.text()).toContain(t('import.sameChart'))
    expect(cards()[0]?.attributes('data-choice')).toBe('skip')
  })

  it('stops refreshInBackground immediately on Clear List without starting extra reads (Neon B1)', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz')

    const read = current.library.songsNow.bind(current.library)
    let calls = 0
    let releaseRead1 = () => {}
    const holdRead1 = new Promise<void>((resolve) => {
      releaseRead1 = resolve
    })
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await read()
      if (calls === 1) {
        await churnSongbook(current)
        await holdRead1
      }
      return rows
    })

    const existing = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...existing, updatedAt: existing.updatedAt + 1 })
    await vi.waitFor(() => {
      expect(calls).toBe(1)
    })

    // Clear List while Read #1 is in flight and already invalidated.
    await current.wrapper.get('[data-testid="import-clear-all"]').trigger('click')
    await nextTick()
    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(0)

    releaseRead1()
    await current.settle()
    // Cancelled refreshInBackground must exit after Read #1 instead of running Reads #2..#3.
    expect(calls).toBe(1)
  })

  it('runs a coalesced pending follow-up refresh when a 4th sync page lands mid-Read #3 (Opus NB2)', async () => {
    const text = '{title: Page Four}\n[G]Page Four'
    app = await libraryApp([song(1), chart(1, 1, '[G]Existing')], '/import')
    const current = app
    await reviewPaste(text)
    expect(current.wrapper.get('[data-testid="import-card"]').attributes('data-choice')).toBe('new')

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      calls += 1
      const rows = await origSongs()
      if (calls <= 2) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      const rows = await origArr(ids)
      if (calls === 3) {
        // Page 4 adds the matching chart after Read #3 captured arrangements, setting backgroundRefresh.pending = true.
        await storeElsewhere(text, '6')
        await churnSongbook(current)
      }
      return rows
    })

    await churnSongbook(current)
    await vi.waitFor(() => {
      const card = current.wrapper.get('[data-testid="import-card"]')
      expect(card.text()).toContain(t('import.sameChart'))
      expect(card.attributes('data-choice')).toBe('skip')
    })
    expect(calls).toBe(4)
  })

  it('isolates reading promises across account switches so a prior session read failure never blocks the new account (Neon NB1)', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Alice')], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz')

    let rejectAliceRead: (error: Error) => void = () => {}
    const origSongs = current.library.songsNow.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(() => {
      calls += 1
      if (calls === 1) {
        return new Promise((_, reject) => {
          rejectAliceRead = reject
        })
      }
      return origSongs()
    })

    const existing = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...existing, updatedAt: existing.updatedAt + 1 })
    await vi.waitFor(() => {
      expect(calls).toBe(1)
    })

    const { LibraryReadError } = await import('@/stores/library')
    await current.switchTo(BOB, [song(2, { title: 'Bob Song' })])
    // Start Bob's review while Alice's read is still pending, then reject Alice's read as a closed handle.
    await current.wrapper
      .get('[data-testid="import-paste"]')
      .setValue('{title: For Bob}\n[D]For Bob')
    buttonNamed(t('action.reviewPaste')).click()
    rejectAliceRead(new LibraryReadError('closed handle'))
    await current.settle()

    const titles = current.wrapper
      .findAll<HTMLInputElement>('[data-testid="import-title"]')
      .map((input) => input.element.value)
    expect(titles).toContain('For Bob')
  })

  it('clears committed cards without leaking Done when the account switches right after the write commits (Opus NB3)', async () => {
    app = await libraryApp([song(1, { title: 'Alice Existing' })], '/import')
    const current = app
    const aliceTables = tables()
    await reviewPaste('{title: Alice Commit}\n[C]Alice Commit')

    let switched = false
    faults.afterImport = async () => {
      await current.switchTo(BOB, [song(2, { title: 'Bob Song' })])
      switched = true
    }
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await vi.waitFor(() => {
      expect(switched).toBe(true)
    })
    await current.settle()

    expect((await aliceTables.songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Alice Commit',
      'Alice Existing',
    ])
    expect(current.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(0)
    expect(current.wrapper.find('[data-testid="import-done"]').exists()).toBe(false)
  })

  it('does not publish a stale fallback from a late file review while runImport waits on a newer read that fails (Sol R2 NB)', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    await reviewPaste('[G]Luz')
    await reviewPaste('{title: Nueva}\n[D]Nueva')

    const cards = () => current.wrapper.findAll('[data-testid="import-card"]')
    expect(cards()[0]?.text()).toContain(t('import.sameChart'))
    expect(cards()[0]?.attributes('data-choice')).toBe('skip')

    const origSongs = current.library.songsNow.bind(current.library)
    const origArr = current.library.arrangementsOf.bind(current.library)
    let songCalls = 0
    let releaseRead1 = () => {}
    const holdRead1 = new Promise<void>((resolve) => {
      releaseRead1 = resolve
    })
    let releaseRead4 = () => {}
    const holdRead4 = new Promise<void>((resolve) => {
      releaseRead4 = resolve
    })

    vi.spyOn(current.library, 'songsNow').mockImplementation(async () => {
      songCalls += 1
      if (songCalls === 1) await holdRead1
      if (songCalls === 4) {
        await holdRead4
        throw new TypeError('read failed')
      }
      const rows = await origSongs()
      if (songCalls <= 3) await churnSongbook(current)
      return rows
    })
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => origArr(ids))

    // Delete Song 1 -> Read #1 runs with [] and blocks before returning.
    const existing = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...existing, deletedAt: Date.now() })
    await vi.waitFor(() => {
      expect(songCalls).toBe(1)
    })

    // Late file joins Read #1 via indexed(gen) (hits MAX_INDEX_READS on Read #3 while importing === true).
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    const late = new File(['{title: Tarde}\n[D]Tarde'], 'tarde.chordpro', { type: 'text/plain' })
    const bytes = await late.arrayBuffer()
    Object.defineProperty(late, 'arrayBuffer', { value: () => Promise.resolve(bytes) })
    Object.defineProperty(input.element, 'files', { value: [late], configurable: true })
    void input.trigger('change')
    await flushPromises()

    // Press Import -> runImport needs Reads #2..#4; Read #4 will fail.
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()

    releaseRead1()
    await vi.waitFor(() => {
      expect(songCalls).toBe(4)
      expect(current.wrapper.text()).toContain('tarde.chordpro')
    })
    await flushPromises()
    await nextTick()

    // Late file's bounded fallback must NOT have published stale [] to existing cards while Read #4 is pending or failed.
    expect(cards()[0]?.text()).toContain(t('import.sameChart'))
    releaseRead4()
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.failed'))
    })
    expect(cards()[0]?.text()).toContain(t('import.sameChart'))
    expect(cards()[0]?.attributes('data-choice')).toBe('skip')
  })

  it('invalidates an in-flight background read before shownNow() so a user-chosen New card never drops unmatched (Opus R2 NB2)', async () => {
    const text = '{title: Luz}\n[G]Luz'
    app = await libraryApp([song(1), chart(1, 1, '[C]Existing')], '/import')
    const current = app
    await reviewPaste(text)

    // User explicitly sets Skip -> New (chosen = true, matched = false).
    const radio = (key: 'import.choice.new' | 'import.choice.skip') =>
      must(
        current.wrapper
          .get('[data-testid="import-card"]')
          .findAll('label')
          .find((label) => label.text().includes(t(key))),
      ).get('input')
    await radio('import.choice.skip').setValue(true)
    await radio('import.choice.new').setValue(true)
    await current.settle()

    const origArr = current.library.arrangementsOf.bind(current.library)
    let arrCalls = 0
    let releaseArr1 = () => {}
    vi.spyOn(current.library, 'arrangementsOf').mockImplementation(async (ids) => {
      arrCalls += 1
      const rows = await origArr(ids)
      if (arrCalls === 1) {
        return new Promise((resolve) => {
          releaseArr1 = () => {
            resolve(rows)
          }
        })
      }
      return rows
    })

    // Another window saves a copy -> background refresh reads it and pauses right before returning.
    await storeElsewhere(text, '9')
    await churnSongbook(current)
    await vi.waitFor(() => {
      expect(arrCalls).toBe(1)
    })

    // Release the background read and click Import in the same tick so readIndex resumes before runImport's nextTick() finishes.
    releaseArr1()
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')

    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain(t('import.rechecked'))
    })
    expect(await tables().songs.count()).toBe(1)
    expect(current.wrapper.get('[data-testid="import-card"]').text()).toContain(
      t('import.sameChart'),
    )
  })

  it('does not leak readFailed across an account switch when a prior session paste read rejects (Opus R2 NB3)', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app

    let rejectAlicePaste: (error: Error) => void = () => {}
    const origSongs = current.library.songsNow.bind(current.library)
    let calls = 0
    vi.spyOn(current.library, 'songsNow').mockImplementation(() => {
      calls += 1
      if (calls === 1) {
        return new Promise((_, reject) => {
          rejectAlicePaste = reject
        })
      }
      return origSongs()
    })

    await current.wrapper.get('[data-testid="import-paste"]').setValue('{title: Alice}\n[G]Alice')
    buttonNamed(t('action.reviewPaste')).click()
    await vi.waitFor(() => {
      expect(calls).toBe(1)
    })

    await current.switchTo(BOB, [song(2, { title: 'Bob Song' })])
    rejectAlicePaste(new TypeError('prior session read failed'))
    await current.settle()

    expect(current.wrapper.text()).not.toContain(t('import.readFailed'))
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
    await vi.waitFor(() => {
      expect(current.wrapper.find('[data-testid="import-done"]').exists()).toBe(true)
    })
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
