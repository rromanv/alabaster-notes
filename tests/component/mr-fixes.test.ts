import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { batchFiles, batchZipFiles } from '@/export/batch'
import { zipFile } from '@/export/download'
import { format, t } from '@/copy/en'
import { MAX_REJECTION_ITEMS } from '@/import/read-files'
import { libraryTables } from '@/db/records'
import { failureKey } from '@/library/messages'
import { LIMITS } from '../../src/shared/limits'

import { ALICE, BOB } from '../support/fake-api'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

/**
 * Mid-review correctness fixes (MR PLAN-MIDREVIEW.md W1) on a real enrolled library. Failures are
 * injected only where a real browser would produce them: a read that rejects, a chunk that
 * doesn't arrive.
 */
const faults = vi.hoisted(() => ({
  /** Rejects the next arrangement page read, once `until` settles. */
  pageRead: null as null | { until: Promise<unknown> },
  /** Makes the search index chunk fail as a missing file would. */
  indexChunk: false,
  /** Makes the next import find its target changed in another window. */
  importChanged: false,
  /** Holds the next import's write until it settles. */
  importHeld: null as null | Promise<unknown>,
  /** Runs once the next import's write is done, before the view hears back. */
  afterImport: null as null | (() => void),
  /** Runs just before the next import's write, after the view's own check. */
  beforeImport: null as null | (() => Promise<void>),
  /** Hands each arrangement page over in reverse id order, as no index promises otherwise. */
  reversePages: false,
}))

vi.mock('@/db/library/operations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/library/operations')>()
  return {
    ...actual,
    importBatch: async (...args: Parameters<typeof actual.importBatch>) => {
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
      const after = faults.afterImport
      if (after !== null) {
        faults.afterImport = null
        const result = await actual.importBatch(...args)
        after()
        return result
      }
      if (!faults.importChanged) return actual.importBatch(...args)
      faults.importChanged = false
      return { kind: 'changed' } as const
    },
  }
})

vi.mock('@/db/library/live', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/library/live')>()
  return {
    ...actual,
    forEachArrangementPage: async (...args: Parameters<typeof actual.forEachArrangementPage>) => {
      const fault = faults.pageRead
      if (fault === null && faults.reversePages) {
        const [db, size, visit] = args
        return actual.forEachArrangementPage(db, size, (page) => visit([...page].reverse()))
      }
      if (fault === null) return actual.forEachArrangementPage(...args)
      faults.pageRead = null
      await fault.until
      throw new DOMException('read failed', 'UnknownError')
    },
  }
})

vi.mock('@/library/song-index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/library/song-index')>()
  return {
    get SongIndex() {
      if (faults.indexChunk) {
        throw new TypeError('Failed to fetch dynamically imported module: /assets/song-index.js')
      }
      return actual.SongIndex
    },
  }
})

let app: LibraryApp | null = null
afterEach(() => {
  app?.close()
  app = null
  faults.pageRead = null
  faults.indexChunk = false
  faults.importChanged = false
  faults.importHeld = null
  faults.afterImport = null
  faults.beforeImport = null
  faults.reversePages = false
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

async function waitForFilesRead(target: LibraryApp): Promise<void> {
  await vi.waitFor(() => {
    expect(
      target.wrapper.get('[data-testid="import-files"]').attributes('aria-busy'),
    ).toBeUndefined()
  })
  await target.settle()
}

describe('the search index fails where it happens (F3)', () => {
  it('a failed read on the open songbook marks it unavailable; search stays on titles', async () => {
    faults.pageRead = { until: Promise.resolve() }
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')])
    const handle = must(app.library.access()?.library())
    expect(handle.state).toBe('unavailable')
    expect(app.library.indexReady).toBe(false)
    expect(app.readiness.recovery).toBeNull()
  })

  it('a read that fails after the account switched changes nothing in either songbook', async () => {
    // The read fails only once the switch is done, however long the switch takes.
    let release = () => {}
    faults.pageRead = { until: new Promise<void>((resolve) => (release = resolve)) }
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/library', { settle: false })
    const alice = must(app.library.access()?.library())
    const bob = await app.switchTo(BOB, [song(2)])
    release()
    await app.settle()
    expect(alice.state).toBe('open')
    expect(must(app.library.access()?.library()).state).toBe('open')
    expect(bob.session.userId).toBe(BOB.id)
    expect(app.readiness.recovery).toBeNull()
  })

  it('a missing index chunk shows Reload once and leaves storage open', async () => {
    faults.indexChunk = true
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')])
    expect(app.readiness.recovery).toBe('chunk-failed')
    expect(must(app.library.access()?.library()).state).toBe('open')
    expect(app.library.indexReady).toBe(false)
  })
})

describe('the index orders arrangements as the song does (F6)', () => {
  it('summarizes a song from its first arrangement by creation, then by id', async () => {
    // Neither has `createdAt`, so the lower id comes first, whatever order they are read in.
    faults.reversePages = true
    app = await libraryApp([
      song(1),
      chart(9, 1, '{artist: Second}\n{key: D}\n[D]Luz', 'Second'),
      chart(3, 1, '{artist: First}\n{key: G}\n[G]Luz', 'First'),
    ])
    expect(app.library.indexReady).toBe(true)
    expect(app.library.summaryOf(songId(1))?.artist).toBe('First')
  })
})

describe('Edit details never drops a chart while saying Saved (F1)', () => {
  it('a first chart that can’t be written saves nothing and stays on the form', async () => {
    app = await libraryApp([song(1, { title: 'Luz' })], `/songs/${songId(1)}/edit`)
    const before = await tables().songs.get(songId(1))
    const outboxBefore = await tables().outbox.count()
    await app.wrapper.get('input[name="title"]').setValue('Luz del alba')
    // 201 valid artist lines of 300 characters each: together they pass the chart's limit.
    const line = 'A'.repeat(300)
    const addButton = buttonNamed(t('form.addArtist'))
    for (let i = 0; i < 201; i += 1) addButton.click()
    await flushPromises()
    for (let i = 0; i < 201; i += 1) {
      const input = app.wrapper.get<HTMLInputElement>(`input[name="artists.${i}"]`).element
      input.value = line
      input.dispatchEvent(new Event('input'))
    }
    await flushPromises()
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(app.wrapper.get('[data-testid="save-status"]').attributes('data-state')).toBe('failed')
    expect(app.wrapper.text()).toContain(t('save.failed'))
    expect(app.router.currentRoute.value.name).toBe('song-edit')
    expect(await tables().songs.get(songId(1))).toEqual(before)
    expect(await tables().arrangements.where('songId').equals(songId(1)).count()).toBe(0)
    expect(await tables().outbox.count()).toBe(outboxBefore)
  }, 30_000)
})

describe('Import keeps what it has when the songbook can’t be read (F4)', () => {
  it('one unreadable file is listed; the readable one still gets its card', async () => {
    app = await libraryApp([song(1)], '/import')
    const input = app.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    const good = new File(['{title: Luz}\n[G]Luz'], 'luz.chordpro', { type: 'text/plain' })
    const bad = new File(['x'], 'broken.chordpro', { type: 'text/plain' })
    Object.defineProperty(bad, 'arrayBuffer', {
      value: () => Promise.reject(new DOMException('gone', 'NotReadableError')),
    })
    Object.defineProperty(input.element, 'files', { value: [bad, good], configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)
    expect(app.wrapper.get('[data-testid="import-rejected"]').text()).toContain(
      format('import.reject.unreadable', { name: 'broken.chordpro' }),
    )
    expect(app.wrapper.text()).toContain('luz.chordpro')
  })

  it('a paste the songbook can’t check keeps its text and adds no card', async () => {
    app = await libraryApp([song(1)], '/import')
    must(app.library.access()?.library()).markUnavailable()
    await app.settle()
    const box = app.wrapper.get<HTMLTextAreaElement>('[data-testid="import-paste"]')
    await box.setValue('{title: Luz}\n[G]Luz')
    buttonNamed(t('action.reviewPaste')).click()
    await app.settle()
    expect(box.element.value).toBe('{title: Luz}\n[G]Luz')
    expect(app.wrapper.find('[data-testid="import-commit"]').exists()).toBe(false)
  })
})

describe('Import keeps the changed line when its re-read fails (F4)', () => {
  it('shows what changed, not that the songbook couldn’t be read, and keeps the card', async () => {
    app = await libraryApp([song(1)], '/import')
    await app.wrapper.get('[data-testid="import-paste"]').setValue('{title: Luz}\n[G]Luz')
    buttonNamed(t('action.reviewPaste')).click()
    await app.settle()
    faults.importChanged = true
    // Import's own check before it writes reads fine; the read after "changed" fails.
    const library = app.library
    const read = library.arrangementsOf.bind(library)
    let calls = 0
    vi.spyOn(library, 'arrangementsOf').mockImplementation((ids) =>
      ++calls === 2 ? Promise.reject(new TypeError('read failed')) : read(ids),
    )
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    expect(app.wrapper.text()).toContain(t('import.changed'))
    expect(app.wrapper.text()).not.toContain(t('import.readFailed'))
    expect(app.wrapper.find('[data-testid="import-commit"]').exists()).toBe(true)
  })
})

describe('a full device is described by what each screen offers (F41)', () => {
  it('offers Export a Copy only on the form, which has one', () => {
    expect(failureKey('storage-full', 'form')).toBe('form.storageFull')
    expect(t('form.storageFull')).toContain('export a copy')
    expect(failureKey('storage-full')).toBe('song.storageFull')
    expect(t('song.storageFull')).not.toMatch(/export/i)
    expect(t('import.storageFull')).toContain('nothing was imported')
  })
})

describe('the switch dialog confirms what it showed (F7, MR A1)', () => {
  async function openSwitch(before?: () => void): Promise<Element> {
    const current = must(app)
    await current.router.push('/settings')
    await current.settle()
    current.account.mismatch = { email: BOB.email, userId: BOB.id }
    await current.settle()
    before?.()
    await current.wrapper.get('[data-testid="account-notice"]').get('button').trigger('click')
    await current.settle()
    return must(document.querySelector('[data-testid="switch-dialog"]'))
  }

  it('prepares comparison-only switch consent without an open editor (I8-3)', async () => {
    app = await libraryApp([song(1)])
    await tables().conflicts.add({
      id: crypto.randomUUID(),
      libraryId: ALICE.library,
      entityType: 'tag',
      entityId: crypto.randomUUID(),
      status: 'open',
      baseRevision: 1,
      local: { label: 'Shelf' },
      remote: { label: 'Box' },
      createdAt: 1,
    })
    const current = app
    const dialog = await openSwitch(() => {
      current.account.outbox = 0
    })
    await vi.waitFor(() => {
      expect(dialog.textContent).toContain(
        format('account.switch.unsynced', { owner: ALICE.email }),
      )
      expect(dialog.querySelector('[data-testid="switch-checking"]')).toBeNull()
    })
    expect(dialog.textContent).not.toContain('Shelf')
    expect(dialog.querySelector('[data-testid="export-panel"]')).not.toBeNull()
    expect(labelsOf(dialog)).toContain(t('account.switch.backupOptional'))
    expect(labelsOf(dialog)).toContain(t('export.songsFirst'))
    expect(dialog.textContent).toContain(t('export.notBackup'))
  })

  it('an unreadable songbook says its edits can’t be checked and offers Try Again, not Switch', async () => {
    app = await libraryApp([song(1)])
    app.readiness.libraryStorage = 'unavailable'
    const dialog = await openSwitch()
    expect(dialog.textContent).toContain(
      format('account.switch.unsyncedUnknown', { owner: ALICE.email }),
    )
    const labels = [...dialog.querySelectorAll('button')].map((b) => b.textContent.trim())
    expect(labels).toContain(t('action.tryAgain'))
    expect(labels).not.toContain(t('account.switch.confirm'))
  })

  it('an edit made while the dialog is open doesn’t change what it shows', async () => {
    app = await libraryApp([song(1)])
    const dialog = await openSwitch()
    expect(dialog.textContent).not.toContain(
      format('account.switch.unsynced', { owner: ALICE.email }),
    )
    app.account.outbox = 1
    await app.settle()
    await vi.waitFor(() => {
      expect(dialog.querySelector('[data-testid="switch-checking"]')).toBeNull()
    })
    expect(dialog.textContent).not.toContain(
      format('account.switch.unsynced', { owner: ALICE.email }),
    )
    expect(labelsOf(dialog)).not.toContain(t('export.songsFirst'))
    expect(labelsOf(dialog)).toContain(t('account.switch.backupOptional'))
  })

  function labelsOf(dialog: Element): string[] {
    return [...dialog.querySelectorAll('button')].map((b) => b.textContent.trim())
  }

  it('a songbook still reconnecting has no count yet: only the recovery line and Try Again', async () => {
    app = await libraryApp([song(1)])
    const current = app
    const dialog = await openSwitch(() => {
      current.readiness.library = 'unknown'
    })
    expect(dialog.textContent).toContain(
      format('account.switch.unsyncedUnknown', { owner: ALICE.email }),
    )
    expect(dialog.textContent).not.toContain(
      format('account.switch.bodyIncomplete', { owner: ALICE.email }),
    )
    expect(labelsOf(dialog)).not.toContain(t('account.switch.confirm'))
  })

  it('a switch that finds the count unreadable reopens on Try Again; recovering offers Switch again', async () => {
    app = await libraryApp([song(1)])
    const switching = vi.spyOn(app.account, 'switchAccount').mockResolvedValueOnce('unreadable')
    const dialog = await openSwitch()
    buttonNamed(t('account.switch.confirm')).click()
    await app.settle()
    // The fifth argument rechecks the open charts just before the switch (B3 Sol R7).
    expect(switching).toHaveBeenCalledWith(
      BOB.id,
      0,
      ALICE.id,
      must(app.account.profile).libraryId,
      expect.any(Function),
      expect.stringMatching(/^[a-f0-9]{64}$/),
    )
    const reopened = must(document.querySelector('[data-testid="switch-dialog"]'))
    expect(reopened.textContent).toContain(
      format('account.switch.unsyncedUnknown', { owner: ALICE.email }),
    )
    expect(labelsOf(reopened)).toContain(t('action.tryAgain'))
    expect(labelsOf(reopened)).not.toContain(t('account.switch.confirm'))
    buttonNamed(t('action.tryAgain')).focus()
    buttonNamed(t('action.tryAgain')).click()
    await app.settle()
    expect(labelsOf(dialog.isConnected ? dialog : reopened)).toContain(t('account.switch.confirm'))
    // Try Again is gone; focus moves to the Switch it revealed, not to the dialog itself.
    expect(document.activeElement?.textContent.trim()).toBe(t('account.switch.confirm'))
  })

  it('Try Again leaves focus where the musician moved it while it ran', async () => {
    app = await libraryApp([song(1)])
    const current = app
    vi.spyOn(current.account, 'switchAccount').mockResolvedValueOnce('unreadable')
    await openSwitch()
    buttonNamed(t('account.switch.confirm')).click()
    await current.settle()
    // Try Again is held, and the musician moves to Cancel before it finishes.
    let finish = () => {}
    vi.spyOn(current.readiness, 'retryStorage').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    buttonNamed(t('action.tryAgain')).focus()
    buttonNamed(t('action.tryAgain')).click()
    await flushPromises()
    const cancel = buttonNamed(t('action.cancel'))
    cancel.focus()
    finish()
    await current.settle()
    expect(document.activeElement).toBe(cancel)
  })

  it('a count that changed before the switch reopens with the new warning and the export offer', async () => {
    app = await libraryApp([song(1)])
    const current = app
    vi.spyOn(current.account, 'switchAccount').mockImplementationOnce(async () => {
      await tables().outbox.bulkAdd(
        [1, 2].map((createdAt) => ({
          userId: ALICE.id,
          libraryId: ALICE.library,
          opId: crypto.randomUUID(),
          entityType: 'tag',
          entityId: crypto.randomUUID(),
          baseRevision: null,
          mutation: { op: 'put', body: { label: `Box ${createdAt}` } },
          status: 'pending' as const,
          attempts: 0,
          createdAt,
        })),
      )
      current.account.outbox = 2
      return Promise.resolve('ask-again')
    })
    await openSwitch()
    buttonNamed(t('account.switch.confirm')).click()
    await current.settle()
    const reopened = must(document.querySelector('[data-testid="switch-dialog"]'))
    expect(reopened.textContent).toContain(
      format('account.switch.unsynced', { owner: ALICE.email }),
    )
    expect(reopened.querySelector('[data-testid="export-panel"]')).not.toBeNull()
    expect(labelsOf(reopened)).toContain(t('account.switch.confirm'))
  })
})

describe('a selection follows the search and filters (F8)', () => {
  const MANY = Array.from({ length: 130 }, (_, i) =>
    song(i + 1, { title: `Song ${String(i + 1).padStart(3, '0')}`, isFavorite: i === 120 }),
  )

  it('keeps a matching song selected beyond the first page, and drops the ones a filter hides', async () => {
    app = await libraryApp(MANY)
    buttonNamed(t('library.select')).click()
    await app.settle()
    buttonNamed(format('library.selectAll', { count: 130 })).click()
    await app.settle()
    expect(app.wrapper.text()).toContain(format('library.selectedCount', { count: 130 }))
    await app.router.replace({ query: { fav: '1' } })
    await app.settle()
    // Song 121 is the only favorite, and sits beyond the first 100 rows.
    expect(app.wrapper.text()).toContain(format('library.selectedCount', { count: 1 }))
  })
})

describe('a typed tag shows its error once the field is left (F10)', () => {
  it('marks an over-long new tag on blur, before any save', async () => {
    app = await libraryApp([song(1)], `/songs/${songId(1)}/edit`)
    const tags = app.wrapper.get('input[name="newTags"]')
    await tags.setValue('x'.repeat(LIMITS.tag + 1))
    await tags.trigger('blur')
    await app.settle()
    expect(tags.attributes('aria-invalid')).toBe('true')
  })
})

describe('round 1 review fixes (PR #10)', () => {
  it('a chosen tag filter shows a check as well as its fill (A9)', async () => {
    app = await libraryApp([song(1, { title: 'Luz' })], `/songs/${songId(1)}/edit`)
    await app.wrapper.get('input[name="newTags"]').setValue('Worship')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    await app.router.push('/library')
    await app.settle()
    await app.wrapper.get('[data-testid="filters-trigger"]').trigger('click')
    await app.settle()
    expect(document.querySelector('[data-testid="tag-check"]')).toBeNull()
    buttonNamed('Worship').click()
    await app.settle()
    expect(document.querySelector('[data-testid="tag-check"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
  })

  it('the rejected-files section is labelled only while its heading is there (F9)', async () => {
    app = await libraryApp([song(1)], '/import')
    const region = must(
      app.wrapper.get('[data-testid="import-rejected-region"]').element.parentElement,
    )
    expect(region.hasAttribute('aria-labelledby')).toBe(false)
    const input = app.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    const bad = new File(['x'], 'notes.bin', { type: 'application/octet-stream' })
    Object.defineProperty(input.element, 'files', { value: [bad], configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)
    expect(region.getAttribute('aria-labelledby')).toBe('rejected-heading')
    expect(document.getElementById('rejected-heading')).not.toBeNull()
  })

  it('Enter again after a new song is saved, while the song screen opens, adds no second song (A5)', async () => {
    app = await libraryApp([], '/songs/new')
    const current = app
    // The song screen is held from opening, so the form stays saved while Enter is pressed again.
    let allow: (value: boolean) => void = () => {}
    const remove = current.router.beforeEach(
      () =>
        new Promise<boolean>((resolve) => {
          allow = resolve
        }),
    )
    await current.wrapper.get('input[name="title"]').setValue('Luz nueva')
    const form = current.wrapper.get('[data-testid="song-form"]')
    await form.trigger('submit')
    await vi.waitFor(() => {
      expect(current.wrapper.get('[data-testid="save-status"]').attributes('data-state')).toBe(
        'saved',
      )
    })
    await form.trigger('submit')
    await current.settle()
    remove()
    allow(true)
    await current.settle()
    expect(await tables().songs.count()).toBe(1)
  })
})

describe('round 2 review fixes (PR #10)', () => {
  it('a file read that finishes during an import adds its card but keeps the imported ones frozen', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app
    // A file whose read only finishes when the test says so.
    let finishRead = () => {}
    const late = new File(['{title: Tarde}\n[G]Tarde'], 'tarde.chordpro', { type: 'text/plain' })
    const bytes = await late.arrayBuffer()
    Object.defineProperty(late, 'arrayBuffer', {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishRead = () => {
            resolve(bytes)
          }
        }),
    })
    await current.wrapper.get('[data-testid="import-paste"]').setValue('{title: Luz}\n[G]Luz')
    buttonNamed(t('action.reviewPaste')).click()
    await current.settle()
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [late], configurable: true })
    void input.trigger('change')
    // The import's write is held, and the file read finishes while it is.
    let finishWrite = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    finishRead()
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain('tarde.chordpro')
    })
    const fieldsets = document.querySelectorAll('[data-testid="import-view"] > fieldset')
    expect(fieldsets).toHaveLength(2)
    expect([...fieldsets].every((fieldset) => fieldset.hasAttribute('disabled'))).toBe(true)
    finishWrite()
    await current.settle()
    expect((await tables().songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Luz',
      'Song 1',
    ])
    // The late card is still there for review, and the cards are open again.
    expect(current.wrapper.text()).toContain('tarde.chordpro')
    expect(current.wrapper.find('[data-testid="import-commit"]').exists()).toBe(true)
    const after = document.querySelectorAll('[data-testid="import-view"] > fieldset')
    expect([...after].some((fieldset) => fieldset.hasAttribute('disabled'))).toBe(false)
  })

  it('a saved form stays frozen while the song screen loads, and if that never happens', async () => {
    app = await libraryApp([song(1, { title: 'Luz' })], `/songs/${songId(1)}/edit`)
    const current = app
    let allow: (value: boolean) => void = () => {}
    const remove = current.router.beforeEach(
      () =>
        new Promise<boolean>((resolve) => {
          allow = resolve
        }),
    )
    const title = current.wrapper.get<HTMLInputElement>('input[name="title"]')
    await title.setValue('Luz del alba')
    const outbox = await tables().outbox.count()
    await current.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await vi.waitFor(() => {
      expect(current.wrapper.get('[data-testid="save-status"]').attributes('data-state')).toBe(
        'saved',
      )
    })
    expect(title.element.closest('fieldset')?.disabled).toBe(true)
    // The navigation is cancelled: still saved, still frozen, and another Save writes nothing.
    allow(false)
    remove()
    await current.settle()
    expect(title.element.closest('fieldset')?.disabled).toBe(true)
    await current.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await current.settle()
    expect(await tables().outbox.count()).toBe(outbox + 1)
  })
})

describe('round 3 review fixes (PR #10)', () => {
  it('a chart identical to one being imported, read meanwhile, is marked and skipped afterwards (IMP-03)', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app
    const text = '{title: Luz}\n[G]Luz de la mañana'
    let finishRead = () => {}
    const same = new File([text], 'luz.chordpro', { type: 'text/plain' })
    const bytes = await same.arrayBuffer()
    Object.defineProperty(same, 'arrayBuffer', {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishRead = () => {
            resolve(bytes)
          }
        }),
    })
    await current.wrapper.get('[data-testid="import-paste"]').setValue(text)
    buttonNamed(t('action.reviewPaste')).click()
    await current.settle()
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [same], configurable: true })
    void input.trigger('change')
    let finishWrite = () => {}
    faults.importHeld = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    finishRead()
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain('luz.chordpro')
    })
    finishWrite()
    await current.settle()
    // The card left is the same chart as the song just imported: it says so and defaults to Skip.
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
    // So pressing Import again adds nothing.
    expect(current.wrapper.find('[data-testid="import-commit"]').attributes('aria-disabled')).toBe(
      'true',
    )
    expect(await tables().songs.count()).toBe(2)
  })
})

describe('round 4 review fixes (PR #10)', () => {
  /** A file whose read only finishes when the test says so. */
  async function heldFile(name: string, text: string): Promise<{ file: File; finish: () => void }> {
    const file = new File([text], name, { type: 'text/plain' })
    const bytes = await file.arrayBuffer()
    let finish = () => {}
    Object.defineProperty(file, 'arrayBuffer', {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finish = () => {
            resolve(bytes)
          }
        }),
    })
    return {
      file,
      finish: () => {
        finish()
      },
    }
  }

  it('a chart read just after an import finishes is checked against the songbook that holds it (IMP-03)', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app
    const text = '{title: Luz}\n[G]Luz de la tarde'
    const late = await heldFile('luz.chordpro', text)
    await current.wrapper.get('[data-testid="import-paste"]').setValue(text)
    buttonNamed(t('action.reviewPaste')).click()
    await current.settle()
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [late.file], configurable: true })
    void input.trigger('change')
    // The file finishes reading the moment the import's write is done, before the screen hears
    // back and before the song list has caught up; no other card is left after the import.
    faults.afterImport = late.finish
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(await tables().songs.count()).toBe(2)
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain('luz.chordpro')
    })
    await current.settle()
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
  })

  it('a card arriving after an import keeps focus on the summary of what was added (A5)', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app
    const late = await heldFile('tarde.chordpro', '{title: Tarde}\n[G]Tarde')
    await current.wrapper.get('[data-testid="import-paste"]').setValue('{title: Luz}\n[G]Luz')
    buttonNamed(t('action.reviewPaste')).click()
    await current.settle()
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    Object.defineProperty(input.element, 'files', { value: [late.file], configurable: true })
    void input.trigger('change')
    const commit = current.wrapper.get<HTMLButtonElement>('[data-testid="import-commit"]')
    commit.element.focus()
    await commit.trigger('click')
    await current.settle()
    const summary = must(document.querySelector<HTMLElement>('[data-testid="import-done"]'))
    expect(document.activeElement).toBe(summary)
    late.finish()
    await vi.waitFor(() => {
      expect(current.wrapper.text()).toContain('tarde.chordpro')
    })
    await current.settle()
    expect(document.activeElement).toBe(summary)
  })
})

describe('round 5 review fixes (PR #10)', () => {
  async function reviewPaste(text: string): Promise<void> {
    const current = must(app)
    await current.wrapper.get('[data-testid="import-paste"]').setValue(text)
    buttonNamed(t('action.reviewPaste')).click()
    await current.settle()
  }

  it('a chart saved in another window before Import is caught by the check Import makes first (IMP-03)', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    const text = '{title: Mañana}\n[D]Mañana'
    await reviewPaste(text)
    expect(current.wrapper.get('[data-testid="import-card"]').attributes('data-choice')).toBe('new')
    // Another window saves the same chart straight to storage; Import is pressed at once.
    const existing = must((await tables().arrangements.toArray())[0])
    await tables().arrangements.put({
      ...existing,
      id: `${existing.id.slice(0, -1)}9`,
      source: text,
    })
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(await tables().songs.count()).toBe(1)
    const card = current.wrapper.get('[data-testid="import-card"]')
    expect(card.text()).toContain(t('import.sameChart'))
    expect(card.attributes('data-choice')).toBe('skip')
  })

  it('a card arriving while Import checks the songbook waits for review, and is not imported', async () => {
    app = await libraryApp([song(1)], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz')
    // Reads of the songbook are held from here.
    const library = current.library
    const read = library.songsNow.bind(library)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    vi.spyOn(library, 'songsNow').mockImplementation(async () => {
      if (++calls === 1) await held
      return read()
    })
    // Another window touches the songbook, so the cards are checked again (that read is held).
    const existing = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...existing, updatedAt: existing.updatedAt + 1 })
    await vi.waitFor(() => {
      expect(calls).toBe(1)
    })
    // A file finishes reading and waits for that check; then Import is pressed and waits too.
    const input = current.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    const late = new File(['{title: Tarde}\n[G]Tarde'], 'tarde.chordpro', { type: 'text/plain' })
    // Its bytes are ready at once, so its card is waiting on the held check before Import.
    const bytes = await late.arrayBuffer()
    Object.defineProperty(late, 'arrayBuffer', { value: () => Promise.resolve(bytes) })
    Object.defineProperty(input.element, 'files', { value: [late], configurable: true })
    await input.trigger('change')
    await flushPromises()
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    // The check finishes and both carry on. Import writes only the cards it was pressed for; this
    // checks the outcome, not which of the two resumes first.
    release()
    await current.settle()
    expect((await tables().songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Luz',
      'Song 1',
    ])
    // The late card is still there, for review.
    expect(current.wrapper.text()).toContain('tarde.chordpro')
  })

  it('a Skip the musician chose stays Skip when a later check finds no match', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz de siempre')], '/import')
    const current = app
    await reviewPaste('[G]Luz de siempre')
    const card = () => current.wrapper.get('[data-testid="import-card"]')
    expect(card().attributes('data-choice')).toBe('skip')
    const radio = (key: 'import.choice.new' | 'import.choice.skip') =>
      must(
        card()
          .findAll('label')
          .find((label) => label.text().includes(t(key))),
      ).get('input')
    // The musician picks New, then Skip again: an explicit choice.
    await radio('import.choice.new').setValue(true)
    await radio('import.choice.skip').setValue(true)
    expect(card().attributes('data-choice')).toBe('skip')
    // The matching song is deleted in another window; the songbook change checks the card again.
    const matching = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...matching, deletedAt: Date.now() })
    await current.settle()
    await vi.waitFor(() => {
      expect(card().text()).not.toContain(t('import.sameChart'))
    })
    expect(card().attributes('data-choice')).toBe('skip')
  })
})

describe('round 6 review fixes (PR #10)', () => {
  async function reviewPaste(text: string): Promise<void> {
    const current = must(app)
    await current.wrapper.get('[data-testid="import-paste"]').setValue(text)
    buttonNamed(t('action.reviewPaste')).click()
    await current.settle()
  }
  /** Each test reviews one chart, so this is its card. */
  const onlyCard = () => must(app).wrapper.get('[data-testid="import-card"]')
  /** Saves a chart to song 1 straight to storage, as another window would. */
  async function storeElsewhere(source: string): Promise<void> {
    const existing = must((await tables().arrangements.toArray())[0])
    await tables().arrangements.put({ ...existing, id: `${existing.id.slice(0, -1)}8`, source })
  }

  it('a Skip turned to New by a check running when Import is pressed stops the import', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz de siempre')], '/import')
    const current = app
    await reviewPaste('[G]Luz de siempre')
    await reviewPaste('{title: Nueva}\n[D]Nueva')
    const cards = () => current.wrapper.findAll('[data-testid="import-card"]')
    expect(cards().map((card) => card.attributes('data-choice'))).toEqual(['skip', 'new'])
    // The matching chart is deleted elsewhere; the check that follows is held, then Import.
    const library = current.library
    const read = library.songsNow.bind(library)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    vi.spyOn(library, 'songsNow').mockImplementation(async () => {
      if (++calls === 1) await held
      return read()
    })
    const matching = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...matching, deletedAt: Date.now() })
    await vi.waitFor(() => {
      expect(calls).toBe(1)
    })
    void current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await flushPromises()
    release()
    await current.settle()
    // The first card now says New, which the musician never saw: nothing is written, not even the
    // card that was New all along, and the line says so.
    expect(cards().map((card) => card.attributes('data-choice'))).toEqual(['new', 'new'])
    expect(await tables().songs.toArray()).toHaveLength(1)
    expect(current.wrapper.text()).toContain(t('import.rechecked'))
  })

  it('a New chosen before its chart was stored elsewhere stops at the match, then imports once seen', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    const text = '{title: Mañana}\n[D]Mañana'
    await reviewPaste(text)
    const radio = (key: 'import.choice.new' | 'import.choice.skip') =>
      must(
        onlyCard()
          .findAll('label')
          .find((label) => label.text().includes(t(key))),
      ).get('input')
    // The musician picks Skip, then New: an explicit New, made before any match existed.
    await radio('import.choice.skip').setValue(true)
    await radio('import.choice.new').setValue(true)
    await storeElsewhere(text)
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(await tables().songs.count()).toBe(1)
    expect(onlyCard().text()).toContain(t('import.sameChart'))
    expect(onlyCard().attributes('data-choice')).toBe('new')
    expect(current.wrapper.text()).toContain(t('import.rechecked'))
    // The musician has now seen the match and keeps New: Import adds it.
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(await tables().songs.count()).toBe(2)
  })

  it('a copy stored between Import’s check and its write is refused inside the write', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    const text = '{title: Mañana}\n[D]Mañana'
    await reviewPaste(text)
    faults.beforeImport = () => storeElsewhere(text)
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(await tables().songs.count()).toBe(1)
    expect(onlyCard().text()).toContain(t('import.sameChart'))
    expect(current.wrapper.text()).toContain(t('import.rechecked'))
  })

  it('editing a card never reads as a songbook change: the Skip stays and the edited card imports', async () => {
    app = await libraryApp([song(1), chart(1, 1, '{title: Luz}\n[G]Luz')], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz')
    await reviewPaste('{title: Nueva}\n[D]Nueva')
    const cards = () => current.wrapper.findAll('[data-testid="import-card"]')
    expect(cards().map((card) => card.attributes('data-choice'))).toEqual(['skip', 'new'])
    // The musician sets a key on the new chart, then presses Import.
    await must(cards()[1]).get('[data-testid="import-key"]').setValue('E')
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(current.wrapper.text()).not.toContain(t('import.rechecked'))
    expect((await tables().songs.toArray()).map((row) => row.title).sort()).toEqual([
      'Nueva',
      'Song 1',
    ])
  })

  it('a card edited to match a stored chart turns to Skip as it is edited, before Import', async () => {
    app = await libraryApp([song(1), chart(1, 1, '{title: Luz}\n[G]Luz')], '/import')
    const current = app
    await reviewPaste('{title: Luz}\n[G]Luz\n')
    const card = () => current.wrapper.get('[data-testid="import-card"]')
    expect(card().attributes('data-choice')).toBe('new')
    buttonNamed(t('action.editChartText')).click()
    await current.settle()
    await card().get('textarea').setValue('{title: Luz}\n[G]Luz')
    // Typed text reaches the card after a pause; Import takes it first.
    await current.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await current.settle()
    expect(card().attributes('data-choice')).toBe('skip')
    expect(card().text()).toContain(t('import.sameChart'))
    expect(current.wrapper.text()).not.toContain(t('import.rechecked'))
    expect(await tables().songs.count()).toBe(1)
  })

  it('when a check turns every card to Skip, Import keeps focus and says why', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], '/import')
    const current = app
    const text = '{title: Mañana}\n[D]Mañana'
    await reviewPaste(text)
    await storeElsewhere(text)
    const commit = current.wrapper.get<HTMLButtonElement>('[data-testid="import-commit"]')
    commit.element.focus()
    await commit.trigger('click')
    await current.settle()
    expect(onlyCard().attributes('data-choice')).toBe('skip')
    expect(commit.attributes('aria-disabled')).toBe('true')
    expect(commit.element.disabled).toBe(false)
    expect(document.activeElement).toBe(commit.element)
    expect(await tables().songs.count()).toBe(1)
  })
})

describe('credit limits apply to what the musician changed (F2)', () => {
  it('refuses an edited artist over 300 characters', async () => {
    app = await libraryApp(
      [song(1, { title: 'Luz' }), chart(1, 1, '{artist: Ana}\n[G]Luz')],
      `/songs/${songId(1)}/edit`,
    )
    await app.wrapper.get('input[name="artists.0"]').setValue('A'.repeat(301))
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(app.wrapper.text()).toContain(t('form.error.tooLong'))
    expect(app.router.currentRoute.value.name).toBe('song-edit')
  })

  it('saves an unrelated edit on a chart whose imported copyright is over the limit', async () => {
    const long = 'C'.repeat(600)
    app = await libraryApp(
      [song(1, { title: 'Luz' }), chart(1, 1, `{copyright: ${long}}\n[G]Luz`)],
      `/songs/${songId(1)}/edit`,
    )
    await app.wrapper.get('input[name="title"]').setValue('Luz del alba')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('song')
    expect((await tables().songs.get(songId(1)))?.title).toBe('Luz del alba')
  })
})

describe('busy actions run once (A5)', () => {
  it('Enter pressed again while a song saves starts no second write', async () => {
    app = await libraryApp([song(1, { title: 'Luz' })], `/songs/${songId(1)}/edit`)
    const outboxBefore = await tables().outbox.count()
    await app.wrapper.get('input[name="title"]').setValue('Luz del alba')
    const form = app.wrapper.get('[data-testid="song-form"]')
    void form.trigger('submit')
    void form.trigger('submit')
    await app.settle()
    expect(await tables().outbox.count()).toBe(outboxBefore + 1)
  })

  it('Import pressed again while it runs imports once', async () => {
    app = await libraryApp([], '/import')
    await app.wrapper.get('[data-testid="import-paste"]').setValue('{title: Luz}\n[G]Luz')
    buttonNamed(t('action.reviewPaste')).click()
    await app.settle()
    const commit = app.wrapper.get('[data-testid="import-commit"]')
    void commit.trigger('click')
    void commit.trigger('click')
    await app.settle()
    expect(await tables().songs.count()).toBe(1)
  })
})

async function chooseSongAction(label: string): Promise<void> {
  document.querySelector<HTMLButtonElement>('[data-testid="song-more"]')?.click()
  await app?.settle()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent.trim() === label,
  )
  if (item === undefined) throw new Error(`no menu item ${label}`)
  item.click()
  await app?.settle()
}

describe('status lines live in regions that were already there (F12)', () => {
  it('the export status is announced in the same node that was mounted, empty, before', async () => {
    app = await libraryApp([song(1), chart(1, 1, '[G]Luz')], `/songs/${songId(1)}`)
    const panel = app.wrapper.get('[data-testid="export-panel"]')
    const region = panel.get('[role="status"]').element
    expect(region.textContent.trim()).toBe('')
    await chooseSongAction(t('export.chordpro'))
    expect(panel.get('[role="status"]').element).toBe(region)
    expect(region.textContent).toContain('.chordpro')
  })
})

describe('document titles name the screen (F27)', () => {
  it('names the song once it’s read, keeps it on an arrangement switch, and leaves on navigation', async () => {
    app = await libraryApp(
      [
        song(1, { title: 'Luz del alba' }),
        chart(1, 1, '[G]Luz'),
        chart(2, 1, '[D]Luz', 'Acoustic'),
      ],
      `/songs/${songId(1)}`,
      { shell: true },
    )
    expect(document.title).toBe('Luz del alba · Alabaster Notes')
    await app.router.replace({ query: { arrangement: '60000000-0000-4000-8000-000000000002' } })
    await app.settle()
    expect(document.title).toBe('Luz del alba · Alabaster Notes')
    await app.router.push('/settings')
    await app.settle()
    expect(document.title).toBe('Settings · Alabaster Notes')
  })

  it('is never empty while a song is read, and names an edit by its song', async () => {
    app = await libraryApp([song(1, { title: 'Luz' })], '/library', { shell: true })
    // Cleared first, so the check below sees the edit screen's own title and not the library's.
    document.title = ''
    await app.router.push(`/songs/${songId(1)}/edit`)
    // The edit screen is up but its song isn't read yet: the title already says Edit.
    expect(document.title).toBe(`${t('form.editTitle')} · Alabaster Notes`)
    await app.settle()
    expect(document.title).toBe(`${format('form.editTitleOf', { title: 'Luz' })} · Alabaster Notes`)
  })

  it('names an edit of a song that doesn’t exist as not found, as the song screen does', async () => {
    app = await libraryApp([song(1)], '/library', { shell: true })
    await app.router.push('/songs/no-such-song/edit')
    await app.settle()
    expect(document.title).toBe(`${t('song.notFound')} · Alabaster Notes`)
  })
})

describe('the navigation shows the section you’re in (F28)', () => {
  it('marks Library current on a song and on Import, and the page itself on Library', async () => {
    app = await libraryApp([song(1)], '/library', { shell: true })
    const library = () =>
      must(document.querySelector('[data-testid="sidebar"] a[href="/library"]')).getAttribute(
        'aria-current',
      )
    expect(library()).toBe('page')
    await app.router.push(`/songs/${songId(1)}`)
    await app.settle()
    expect(library()).toBe('true')
    await app.router.push('/import')
    await app.settle()
    expect(library()).toBe('true')
    await app.router.push('/settings')
    await app.settle()
    expect(library()).toBeNull()
  })
})

describe('copies are named without splitting a character (F30)', () => {
  it('Duplicate Song and Add Arrangement fit an emoji title to the limit', async () => {
    // A full-length emoji title and arrangement name: the copy's name is fitted with fitUtf16,
    // so it stays within the synced limits and is accepted by the entity schemas.
    const title = 'a' + '🎸'.repeat(149) + 'b'
    app = await libraryApp(
      [song(1, { title }), chart(1, 1, '[G]Luz', '🎸'.repeat(60))],
      `/songs/${songId(1)}`,
    )
    await chooseSongAction(t('action.duplicateSong'))
    const songs = await tables().songs.toArray()
    const copy = must(songs.find((entry) => entry.id !== songId(1)))
    expect(copy.title.length).toBeLessThanOrEqual(300)
    expect(/[\uD800-\uDBFF]$/.test(copy.title)).toBe(false)
    await app.router.push(`/songs/${songId(1)}`)
    await app.settle()
    await chooseSongAction(t('action.addArrangement'))
    const names = (await tables().arrangements.where('songId').equals(songId(1)).toArray()).map(
      (entry) => entry.name,
    )
    expect(names).toHaveLength(2)
    for (const name of names) {
      expect(name.length).toBeLessThanOrEqual(120)
      expect(/[\uD800-\uDBFF]$/.test(name)).toBe(false)
    }
  })
})

describe('multi-file ZIP chart import in ImportView', () => {
  it('imports a subset export ZIP, announces ready count alongside rejections, supports Remove Skipped and Clear List, and enforces cumulative queue cap', async () => {
    const existingSource = '{title: Existing Song}\n[G]Already here'
    app = await libraryApp(
      [song(1, { title: 'Existing Song' }), chart(1, 1, existingSource)],
      '/import',
    )
    const input = app.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    expect(input.attributes('accept')).toBeUndefined()
    expect(app.wrapper.find('[data-testid="import-reading-status"]').exists()).toBe(true)

    const exported = await batchFiles(
      [
        { id: '1', title: 'Existing Song' },
        { id: '2', title: 'Brand New Anthem' },
      ],
      [
        { songId: '1', name: 'Original', source: existingSource },
        { songId: '2', name: 'Original', source: '{title: Brand New Anthem}\n[D]Sing aloud' },
      ],
      'chordpro',
      'Untitled',
    )
    const prepared = await zipFile('subset.zip', [
      ...exported.files,
      { name: 'notes.pdf', text: '%PDF-1.4' },
    ])
    const zipBytes = await prepared.blob.arrayBuffer()
    const picked = new File([zipBytes], 'subset.zip', { type: 'application/zip' })
    Object.defineProperty(picked, 'arrayBuffer', { value: () => Promise.resolve(zipBytes) })
    Object.defineProperty(input.element, 'files', { value: [picked], configurable: true })

    await input.trigger('change')
    await waitForFilesRead(app)

    const cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards).toHaveLength(2)
    expect(cards.map((card) => card.attributes('data-choice')).sort()).toEqual(['new', 'skip'])
    expect(app.wrapper.get('[data-testid="import-reading-status"]').text()).toContain(
      format('import.readyCount.other', { count: 2 }),
    )
    expect(app.wrapper.get('[data-testid="import-rejected"]').text()).toContain(
      'subset.zip / notes.pdf',
    )

    // Remove Skipped drops the duplicate card, preserves rejected notices, and keeps the new song ready to import.
    await app.wrapper.get('[data-testid="import-clear-skipped"]').trigger('click')
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(1)
    expect(app.wrapper.get('[data-testid="import-rejected"]').text()).toContain(
      'subset.zip / notes.pdf',
    )

    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    const titles = (await tables().songs.toArray()).map((row) => row.title).sort()
    expect(titles).toEqual(['Brand New Anthem', 'Existing Song'])

    // Cumulative 100-card cap across picks (98 duplicates + 5 files -> 2 added, 3 rejected) + Clear List frees a full skipped queue.
    const makeDupFile = (i: number) => {
      const f = new File([existingSource], `dup${i}.chordpro`, { type: 'text/plain' })
      const buf = new TextEncoder().encode(existingSource).buffer
      Object.defineProperty(f, 'arrayBuffer', { value: () => Promise.resolve(buf) })
      return f
    }
    const firstBatch = Array.from({ length: 98 }, (_, i) => makeDupFile(i))
    Object.defineProperty(input.element, 'files', { value: firstBatch, configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(98)

    const secondBatch = Array.from({ length: 5 }, (_, i) => makeDupFile(98 + i))
    Object.defineProperty(input.element, 'files', { value: secondBatch, configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(100)
    expect(app.wrapper.findAll('[data-testid="import-rejected"] li')).toHaveLength(3)

    // Pasting while full is rejected; Clear List clears all 100 skipped cards in place without writing to the songbook.
    await app.wrapper.get('[data-testid="import-paste"]').setValue('{title: Overflow}\n[C]Nope')
    buttonNamed(t('action.reviewPaste')).click()
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(100)
    const pasteProblem = app.wrapper.get('[data-testid="paste-recovery"]').text()
    expect(pasteProblem).toContain(t('import.pastedName'))
    expect(pasteProblem).toContain(t('import.review.tooMany'))
    expect(app.wrapper.findAll('[data-testid="import-rejected"] li')).toHaveLength(3)

    await app.wrapper.get('[data-testid="import-clear-all"]').trigger('click')
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(0)
    expect(document.activeElement).toBe(input.element)

    // Overflowing archive rejections render cleanly without format() parameter errors (25 individual + 1 summary).
    const manyPdfsZip = await zipFile(
      'pdfs.zip',
      Array.from({ length: MAX_REJECTION_ITEMS + 5 }, (_, i) => ({
        name: `doc-${String(i).padStart(2, '0')}.pdf`,
        text: '%PDF',
      })),
    )
    const manyPdfsBuf = await manyPdfsZip.blob.arrayBuffer()
    const manyPdfsFile = new File([manyPdfsBuf], 'pdfs.zip', { type: 'application/zip' })
    Object.defineProperty(manyPdfsFile, 'arrayBuffer', {
      value: () => Promise.resolve(manyPdfsBuf),
    })
    Object.defineProperty(input.element, 'files', { value: [manyPdfsFile], configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)
    const summaryRows = app.wrapper.findAll('[data-testid="import-rejected"] li')
    expect(summaryRows).toHaveLength(MAX_REJECTION_ITEMS + 1)
    expect(summaryRows.at(-1)?.text()).toBe(
      format('import.rejectMore.type', { name: 'pdfs.zip', count: 5 }),
    )

    // Overflowing zipLoadFailed rejections preserve diagnosis and recovery guidance.
    const zipMod = await import('@/archive/zip')
    const openSpy = vi
      .spyOn(zipMod, 'openHardenedZipFile')
      .mockRejectedValue(new zipMod.ZipChunkLoadError())
    try {
      const unsupported = Array.from(
        { length: MAX_REJECTION_ITEMS },
        (_, i) => new File(['sample'], `loose-${i}.bin`, { type: 'application/octet-stream' }),
      )
      const failingZips = [
        new File([manyPdfsBuf], 'fail-1.zip', { type: 'application/zip' }),
        new File([manyPdfsBuf], 'fail-2.zip', { type: 'application/zip' }),
      ]
      Object.defineProperty(input.element, 'files', {
        value: [...unsupported, ...failingZips],
        configurable: true,
      })
      await input.trigger('change')
      await waitForFilesRead(app)
      const loadRows = app.wrapper.findAll('[data-testid="import-rejected"] li')
      expect(loadRows).toHaveLength(MAX_REJECTION_ITEMS + 1)
      expect(loadRows.at(-1)?.text()).toBe(
        format('import.rejectMore.looseZipLoadFailed', { count: 2 }),
      )
    } finally {
      openSpy.mockRestore()
    }
  })

  it('round-trips a multi-arrangement subset ZIP into an empty songbook, handles dropdown edits, parent-skip/remove rules, and empty-songbook manual linking (AM8)', async () => {
    const battleSource = '{title: Battle Belongs}\n{key: G}\n[G]When all I see'
    // 1. Empty songbook: import Battle Belongs with Original + Original (copy) sharing identical bytes.
    app = await libraryApp([], '/import')
    const input = app.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')

    const exported = await batchFiles(
      [{ id: '1', title: 'Battle Belongs' }],
      [
        { songId: '1', name: 'Original', source: battleSource },
        { songId: '1', name: 'Original (copy)', source: battleSource },
      ],
      'chordpro',
      'Untitled',
    )
    const prepared = await zipFile('battle.zip', batchZipFiles(exported))
    const zipBytes = await prepared.blob.arrayBuffer()
    const picked = new File([zipBytes], 'battle.zip', { type: 'application/zip' })
    Object.defineProperty(picked, 'arrayBuffer', { value: () => Promise.resolve(zipBytes) })
    Object.defineProperty(input.element, 'files', { value: [picked], configurable: true })

    await input.trigger('change')
    await waitForFilesRead(app)

    let cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards).toHaveLength(2)
    expect(cards[0]?.attributes('data-choice')).toBe('new')
    expect(cards[1]?.attributes('data-choice')).toBe('arrangement')
    expect(cards[0]?.get('[data-testid="import-linked-children"]').text()).toBe(
      t('import.linkedChildren.one'),
    )
    expect(cards[1]?.get('[data-testid="import-auto-linked"]').text()).toBe(
      format('import.matchedInImport', { title: 'Battle Belongs' }),
    )
    expect(cards[0]?.text()).not.toContain(t('import.sameTitleInImport'))
    expect(cards[1]?.text()).not.toContain(t('import.sameTitleInImport'))

    // Switching parent card 1 to Skip triggers targetBatchGone on card 2 and hides auto-link note (AM4/AM5).
    const card1Skip = must(
      cards[0]?.findAll('label').find((label) => label.text().includes(t('import.choice.skip'))),
    ).get('input')
    await card1Skip.setValue(true)
    await app.settle()
    cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards[1]?.get('[data-testid="target-gone"]').text()).toBe(t('import.targetNoneLeft'))
    expect(cards[1]?.find('[data-testid="import-auto-linked"]').exists()).toBe(false)

    // Switch card 1 back to New, then commit -> 1 song with 2 arrangements in exact Original -> Original (copy) order!
    const card1New = must(
      cards[0]?.findAll('label').find((label) => label.text().includes(t('import.choice.new'))),
    ).get('input')
    await card1New.setValue(true)
    await app.settle()
    // Re-pick card 1 in card 2's target select (also verifies dropdown-only change survives ensureIndex(true), Opus B2!).
    const targetSelect = must(
      app.wrapper.findAll('[data-testid="import-card"]')[1],
    ).get<HTMLSelectElement>('[data-testid="import-target"]')
    const firstBatchOpt = must(
      targetSelect.findAll('option').find((o) => o.element.value.startsWith('candidate:')),
    )
    await targetSelect.setValue(firstBatchOpt.element.value)
    await app.settle()

    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    const songs = await tables().songs.toArray()
    expect(songs).toHaveLength(1)
    const savedSong = must(songs[0])
    expect(savedSong.title).toBe('Battle Belongs')
    const arrs = (await tables().arrangements.where('songId').equals(savedSong.id).toArray()).sort(
      (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
    )
    expect(arrs.map((a) => a.name)).toEqual(['Original', 'Original (copy)'])

    // 2. Remove Skipped promotion (AM4): re-import a 3-chart manifest where Original is skipped;
    //    manually skip a parent in a brand-new 2-chart group and Remove Skipped -> survivor promotes to New!
    const freshBatch = await batchFiles(
      [{ id: '2', title: 'Fresh Anthem' }],
      [
        { songId: '2', name: 'Original', source: '{title: Fresh Anthem}\n[C]First' },
        { songId: '2', name: 'Acoustic', source: '{title: Fresh Anthem}\n[C]Second' },
      ],
      'chordpro',
      'Untitled',
    )
    const freshZip = await zipFile('fresh.zip', batchZipFiles(freshBatch))
    const freshBytes = await freshZip.blob.arrayBuffer()
    const freshFile = new File([freshBytes], 'fresh.zip', { type: 'application/zip' })
    Object.defineProperty(freshFile, 'arrayBuffer', { value: () => Promise.resolve(freshBytes) })
    Object.defineProperty(input.element, 'files', { value: [freshFile], configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)

    cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards.map((c) => c.attributes('data-choice'))).toEqual(['new', 'arrangement'])
    const freshSkip = must(
      cards[0]?.findAll('label').find((l) => l.text().includes(t('import.choice.skip'))),
    ).get('input')
    await freshSkip.setValue(true)
    await app.settle()
    expect(
      app.wrapper
        .findAll('[data-testid="import-card"]')[1]
        ?.get('[data-testid="target-gone"]')
        .text(),
    ).toBe(t('import.targetBatchGone'))
    // Remove Skipped removes the skipped parent and promotes the unchosen sibling cleanly to New!
    await app.wrapper.get('[data-testid="import-clear-skipped"]').trigger('click')
    await app.settle()
    cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.attributes('data-choice')).toBe('new')
  })

  it('supports manual in-batch linking on an empty songbook and parent edits on a songbook-matched group without false rechecked (AM8)', async () => {
    // 1. Empty songbook manual linking of two loose files (Opus B4).
    app = await libraryApp([], '/import')
    const emptyInput = app.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')
    const makeLoose = (name: string, body: string) => {
      const f = new File([body], name, { type: 'text/plain' })
      const buf = new TextEncoder().encode(body).buffer
      Object.defineProperty(f, 'arrayBuffer', { value: () => Promise.resolve(buf) })
      return f
    }
    Object.defineProperty(emptyInput.element, 'files', {
      value: [
        makeLoose('Grace - Original.chordpro', '{title: Grace}\n[G]V1'),
        makeLoose('Grace - Acoustic.chordpro', '{title: Grace}\n[D]V2'),
      ],
      configurable: true,
    })
    await emptyInput.trigger('change')
    await waitForFilesRead(app)
    const looseCards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(looseCards).toHaveLength(2)
    const arrRadio = must(
      looseCards[1]
        ?.findAll('label')
        .find((l) => l.text().includes(t('import.choice.arrangement'))),
    ).get('input')
    await arrRadio.setValue(true)
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="import-card"]')[1]?.attributes('data-choice')).toBe(
      'arrangement',
    )
    const arrNameInput = must(
      app.wrapper.findAll('[data-testid="import-card"]')[1],
    ).get<HTMLInputElement>('[data-testid="import-arrangement-name"]')
    expect(arrNameInput.element.value).toBe('Acoustic')
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    expect(await tables().songs.count()).toBe(1)
    expect((await tables().arrangements.toArray()).map((a) => a.name).sort()).toEqual([
      'Acoustic',
      'Original',
    ])

    // 2. Songbook-matched group: parent matches existing Grace (`Original`), sibling is new (`Bridge`).
    //    Editing parent's chart text re-evaluates the group cleanly so Import succeeds with zero false `rechecked` (Opus B3)!
    const matchedBatch = await batchFiles(
      [{ id: 'g', title: 'Grace' }],
      [
        { songId: 'g', name: 'Original', source: '{title: Grace}\n[G]V1' },
        { songId: 'g', name: 'Bridge', source: '{title: Grace}\n[A]Bridge' },
      ],
      'chordpro',
      'Untitled',
    )
    const matchedZip = await zipFile('grace.zip', batchZipFiles(matchedBatch))
    const matchedBuf = await matchedZip.blob.arrayBuffer()
    const matchedFile = new File([matchedBuf], 'grace.zip', { type: 'application/zip' })
    Object.defineProperty(matchedFile, 'arrayBuffer', { value: () => Promise.resolve(matchedBuf) })
    Object.defineProperty(emptyInput.element, 'files', { value: [matchedFile], configurable: true })
    await emptyInput.trigger('change')
    await waitForFilesRead(app)

    let matchedCards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(matchedCards.map((c) => c.attributes('data-choice'))).toEqual(['skip', 'arrangement'])
    // Edit parent's text so it is no longer an exact match -> whole group re-evaluates to new + in-batch child!
    const editBtn = must(
      matchedCards[0]?.findAll('button').find((b) => b.text().includes(t('action.editChartText'))),
    )
    await editBtn.trigger('click')
    await app.settle()
    await matchedCards[0]
      ?.get('[data-testid="import-card-text"]')
      .setValue('{title: Grace Edited}\n[G]Changed')
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    expect(app.wrapper.text()).not.toContain(t('import.rechecked'))
    matchedCards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(matchedCards).toHaveLength(0)
    expect(await tables().songs.count()).toBe(2)
  })

  it('keeps songbook-matched siblings attached across Remove Skipped and refresh (Sol/Opus B1), recovers stale targets in chooseArrangement (Neon B1), and blocks AM6 oversized bodies (Opus B2)', async () => {
    const origSource = '{title: Grace}\n[G]V1'
    app = await libraryApp(
      [song(1, { title: 'Grace' }), chart(1, 1, origSource, 'Original')],
      '/import',
    )
    const input = app.wrapper.get<HTMLInputElement>('[data-testid="import-files"]')

    // 1. Sol/Opus B1: re-import Grace (Original + Bridge) -> Remove Skipped keeps Bridge attached to Grace
    //    even across a subsequent songbook change!
    const graceBatch = await batchFiles(
      [{ id: '1', title: 'Grace' }],
      [
        { songId: '1', name: 'Original', source: origSource },
        { songId: '1', name: 'Bridge', source: '{title: Grace}\n[A]Bridge' },
      ],
      'chordpro',
      'Untitled',
    )
    const graceZip = await zipFile('grace-update.zip', batchZipFiles(graceBatch))
    const graceBuf = await graceZip.blob.arrayBuffer()
    const graceFile = new File([graceBuf], 'grace-update.zip', { type: 'application/zip' })
    Object.defineProperty(graceFile, 'arrayBuffer', { value: () => Promise.resolve(graceBuf) })
    Object.defineProperty(input.element, 'files', { value: [graceFile], configurable: true })
    await input.trigger('change')
    await waitForFilesRead(app)

    let cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards.map((c) => c.attributes('data-choice'))).toEqual(['skip', 'arrangement'])
    expect(cards[0]?.text()).not.toContain(t('import.sameTitleInImport'))

    await app.wrapper.get('[data-testid="import-clear-skipped"]').trigger('click')
    await app.settle()
    cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.attributes('data-choice')).toBe('arrangement')
    expect(cards[0]?.get('[data-testid="import-auto-linked"]').text()).toBe(
      format('import.matchedInSongbook', { title: 'Grace' }),
    )

    // Trigger a songbook refresh (touch Grace's updatedAt so liveQuery updates library.lists) -> Bridge MUST stay attached to Grace!
    const storedGrace = must(await tables().songs.get(songId(1)))
    await tables().songs.put({ ...storedGrace, updatedAt: storedGrace.updatedAt + 1 })
    await app.settle()
    cards = app.wrapper.findAll('[data-testid="import-card"]')
    expect(cards[0]?.attributes('data-choice')).toBe('arrangement')
    expect(cards[0]?.get('[data-testid="import-auto-linked"]').text()).toBe(
      format('import.matchedInSongbook', { title: 'Grace' }),
    )

    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    expect(await tables().songs.count()).toBe(1)
    expect(
      (await tables().arrangements.where('songId').equals(songId(1)).toArray())
        .map((a) => a.name)
        .sort(),
    ).toEqual(['Bridge', 'Original'])

    // 2. Neon B1: re-selecting Add as an arrangement after a stored target became unavailable picks a live target.
    const makeLoose = (name: string, body: string) => {
      const f = new File([body], name, { type: 'text/plain' })
      const buf = new TextEncoder().encode(body).buffer
      Object.defineProperty(f, 'arrayBuffer', { value: () => Promise.resolve(buf) })
      return f
    }
    Object.defineProperty(input.element, 'files', {
      value: [
        makeLoose('Alpha.chordpro', '{title: Alpha}\n[C]One'),
        makeLoose('Beta.chordpro', '{title: Beta}\n[D]Two'),
      ],
      configurable: true,
    })
    await input.trigger('change')
    await waitForFilesRead(app)
    cards = app.wrapper.findAll('[data-testid="import-card"]')
    // Link Beta to Alpha, then switch Beta to Skip, switch Alpha to Skip, then re-pick Add as an arrangement on Beta!
    const betaArrRadio = must(
      cards[1]?.findAll('label').find((l) => l.text().includes(t('import.choice.arrangement'))),
    ).get('input')
    await betaArrRadio.setValue(true)
    await app.settle()
    const betaSkip = must(
      app.wrapper
        .findAll('[data-testid="import-card"]')[1]
        ?.findAll('label')
        .find((l) => l.text().includes(t('import.choice.skip'))),
    ).get('input')
    await betaSkip.setValue(true)
    const alphaSkip = must(
      app.wrapper
        .findAll('[data-testid="import-card"]')[0]
        ?.findAll('label')
        .find((l) => l.text().includes(t('import.choice.skip'))),
    ).get('input')
    await alphaSkip.setValue(true)
    await app.settle()
    const betaArrAgain = must(
      app.wrapper
        .findAll('[data-testid="import-card"]')[1]
        ?.findAll('label')
        .find((l) => l.text().includes(t('import.choice.arrangement'))),
    ).get('input')
    await betaArrAgain.setValue(true)
    await app.settle()
    const betaCard = must(app.wrapper.findAll('[data-testid="import-card"]')[1])
    expect(betaCard.find('[data-testid="target-gone"]').exists()).toBe(false)
    expect(betaCard.get<HTMLSelectElement>('[data-testid="import-target"]').element.value).toBe(
      `song:${songId(1)}`,
    )

    // 3. Opus B2 (AM6): chart exceeding MAX_BODY_BYTES shows import-too-large alert and blocks Import.
    await app.wrapper.get('[data-testid="import-clear-all"]').trigger('click')
    await app.settle()
    Object.defineProperty(input.element, 'files', {
      value: [makeLoose('Huge.chordpro', '"'.repeat(33_000))],
      configurable: true,
    })
    await input.trigger('change')
    await waitForFilesRead(app)
    const hugeCard = must(app.wrapper.findAll('[data-testid="import-card"]')[0])
    expect(hugeCard.get('[data-testid="import-too-large"]').text()).toBe(t('import.flag.tooLarge'))
    expect(app.wrapper.get('[data-testid="import-commit"]').attributes('aria-disabled')).toBe(
      'true',
    )
    expect(app.wrapper.get('[data-testid="import-blocked"]').text()).toContain(t('import.fixFirst'))
  })
})
