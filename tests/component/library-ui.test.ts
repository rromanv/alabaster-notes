import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setActiveLocale, t as localized } from '@/copy'
import { format, t } from '@/copy/en'
import { libraryTables } from '@/db/records'
import { noticeLabel } from '@/legal/label'
import { NOTICES } from '@/legal/notices.generated'

import { ALICE, BOB } from '../support/fake-api'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

/** B2 screens on a real enrolled library (PLAN.md §6, §7, §17 AM2, AM3, AM6, AM8, AM10). */
let app: LibraryApp | null = null
afterEach(() => {
  app?.close()
  app = null
  setActiveLocale('en')
  document.body.innerHTML = ''
})

function tables() {
  const db = app?.library.access()?.library()?.db
  if (db === null || db === undefined) throw new Error('closed')
  return libraryTables(db)
}

function text(): string {
  return app?.wrapper.text() ?? ''
}

async function type(selector: string, value: string): Promise<void> {
  const input = app?.wrapper.get(selector)
  await input?.setValue(value)
  await app?.settle()
}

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

const LIBRARY = [
  song(1, { title: 'Corazón Abierto', language: 'es' }),
  chart(1, 1, '{title: Corazón Abierto}\n{artist: Ana Ruiz}\n{key: G}\n[G]Te doy mi co[C]razón'),
  song(2, { title: 'Morning Light', isDraft: true }),
  chart(2, 2, '{title: Morning Light}\n{tempo: 72 bpm}\n[D]Rise and shine'),
  song(3, { title: 'Bob’s Song' }),
]

describe('Library', () => {
  it.each(['en', 'es'] as const)(
    'does not report a failed save for an unverified catalog read in %s',
    async (locale) => {
      app = await libraryApp([], '/settings/catalog-audit')
      setActiveLocale(locale)
      const { meta } = tables()
      const record = await meta.get('bootstrap')
      if (!record) throw new Error('Expected enrollment')
      await meta.put({ ...record, libraryId: BOB.library })
      await vi.waitFor(() => {
        expect(text()).toContain(localized('perform.notReady'))
      })
      expect(text()).not.toContain(localized('song.actionFailed'))
      expect(text()).not.toContain(localized('storage.unavailable'))
      expect(app.wrapper.find('[data-testid="audit-all-clear"]').exists()).toBe(false)
      await meta.put(record)
      await vi.waitFor(() => {
        expect(text()).toContain(localized('audit.allClearTitle'))
      })
    },
  )

  it('lists songs with their count, artist and key, and searches lyrics without accents', async () => {
    app = await libraryApp(LIBRARY)
    expect(app.wrapper.get('[data-testid="song-count"]').text()).toBe(
      format('library.count.other', { count: 3 }),
    )
    expect(app.wrapper.findAll('[data-testid="song-row"]')).toHaveLength(3)
    const corazonRow = app.wrapper.get(`[data-testid="song-row"][data-song="${songId(1)}"]`)
    expect(corazonRow.text()).toContain('Ana Ruiz')
    expect(corazonRow.get('[data-testid="song-key-pill"]').text()).toBe('G')
    await type('[data-testid="library-search"]', 'corazon doy')
    await vi.waitFor(() => {
      const rows = app?.wrapper.findAll('[data-testid="song-row"]') ?? []
      expect(rows.map((row) => row.attributes('data-song'))).toEqual([songId(1)])
    })
  })

  it('shows the approved search empty state, and Clear Search brings the list back', async () => {
    app = await libraryApp(LIBRARY)
    await type('[data-testid="library-search"]', 'zzzz')
    await vi.waitFor(() => {
      expect(text()).toContain(format('empty.search.headline', { query: 'zzzz' }))
    })
    expect(text()).toContain(t('empty.search.body'))
    const clear = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.clearSearch'))
    await clear?.trigger('click')
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="song-row"]')).toHaveLength(3)
  })

  it('shows the approved empty states with their actions', async () => {
    app = await libraryApp([])
    expect(text()).toContain(t('empty.library.headline'))
    expect(text()).toContain(t('empty.library.body'))
    expect(text()).toContain(t('action.newSong'))
    expect(text()).toContain(t('action.importCharts'))
    await app.router.push('/drafts')
    await app.settle()
    expect(text()).toContain(t('empty.drafts.headline'))
    expect(text()).toContain(t('empty.drafts.body'))
    expect(text()).toContain(t('action.startDraft'))
  })

  it('saves a favorite, with its outbox entry, and keeps the switch warning count live', async () => {
    app = await libraryApp(LIBRARY)
    expect(app.account.outbox).toBe(0)
    const star = app.wrapper.get(`[data-song="${songId(3)}"] button[aria-pressed]`)
    await star.trigger('click')
    await app.settle()
    expect((await tables().songs.get(songId(3)))?.isFavorite).toBe(1)
    expect(app.account.outbox).toBe(1)
  })

  it('redirects /drafts to Library drafts filter and filters Library by status', async () => {
    app = await libraryApp(LIBRARY, '/drafts')
    expect(app.router.currentRoute.value.fullPath).toBe('/library?status=drafts')
    expect(
      app.wrapper.findAll('[data-testid="song-row"]').map((row) => row.attributes('data-song')),
    ).toEqual([songId(2)])
    await app.router.push('/library?status=archived')
    await app.settle()
    expect(text()).toContain(t('library.empty.filtered'))
  })
})

describe('Song screen', () => {
  it('shows a song with no chart truthfully', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(3)}`)
    expect(text()).toContain(t('song.noChart'))
  })

  it('confirms before deleting, then leaves a tombstone and goes back to Library', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}`)
    await chooseSongAction(t('action.deleteSong'))
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')
    expect(dialog?.textContent).toContain(
      format('confirm.deleteSong.title', { title: 'Corazón Abierto' }),
    )
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent.trim() === t('action.deleteSong'),
    )
    confirm?.click()
    await app.settle()
    expect((await tables().songs.get(songId(1)))?.deletedAt).not.toBeNull()
    expect(app.router.currentRoute.value.name).toBe('library')
  })

  it('says when a song isn’t in the songbook', async () => {
    app = await libraryApp(LIBRARY, '/songs/50000000-0000-4000-8000-0000000000ff')
    expect(text()).toContain(t('song.notFound'))
  })
})

describe('Song form', () => {
  it('creates a song with its chart details written into ChordPro', async () => {
    app = await libraryApp(LIBRARY, '/songs/new')
    await type('input[name="title"]', 'Gracia Sublime')
    await type('input[name="tempo"]', '90')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    const id = String(app.router.currentRoute.value.params.songId)
    const arrangement = await tables().arrangements.where('songId').equals(id).first()
    expect(arrangement?.source).toBe('{title: Gracia Sublime}\n{tempo: 90}\n')
    expect(arrangement?.name).toBe(t('name.original'))
  })

  it('saves only what changed: an untouched {tempo: 72 bpm} stays as written', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(2)}/edit`)
    await type('input[name="copyright"]', '2026 Ana')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    const arrangement = await tables().arrangements.get('60000000-0000-4000-8000-000000000002')
    expect(arrangement?.source).toBe(
      '{title: Morning Light}\n{tempo: 72 bpm}\n{copyright: 2026 Ana}\n[D]Rise and shine',
    )
  })

  it('keeps the musician’s edits when the song changed elsewhere, and Load Latest rebases (AM10)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/edit`)
    await type('input[name="alternateTitle"]', 'Open Heart')
    // Another window renames the song meanwhile.
    const current = await tables().songs.get(songId(1))
    if (current === undefined) throw new Error('missing')
    await tables().songs.put({
      ...current,
      title: 'Corazón',
      localRev: (current.localRev ?? 0) + 1,
    })
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(text()).toContain(t('form.changed'))
    const load = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.loadLatest'))
    await load?.trigger('click')
    await app.settle()
    expect((app.wrapper.get('input[name="title"]').element as HTMLInputElement).value).toBe(
      'Corazón',
    )
    expect(
      (app.wrapper.get('input[name="alternateTitle"]').element as HTMLInputElement).value,
    ).toBe('Open Heart')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(await tables().songs.get(songId(1))).toMatchObject({
      title: 'Corazón',
      alternateTitle: 'Open Heart',
    })
  })

  it('validates fields next to them and saves nothing', async () => {
    app = await libraryApp(LIBRARY, '/songs/new')
    await type('input[name="tempo"]', 'fast')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(text()).toContain(t('form.error.title'))
    expect(text()).toContain(t('form.error.tempo'))
    expect(await tables().outbox.count()).toBe(0)
  })
})

describe('Import', () => {
  it('reviews pasted chords over lyrics and imports them as one new song', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await type('[data-testid="import-paste"]', 'Verse 1:\nG     C\nLuz del alba')
    const review = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.reviewPaste'))
    await review?.trigger('click')
    await app.settle()
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(1)
    expect(text()).toContain(t('import.format.chordsOverLyrics'))
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    expect(text()).toContain(t('import.done.one'))
    const songs = (await tables().songs.toArray()).filter(
      (entry) => entry.title === t('name.untitled'),
    )
    expect(songs).toHaveLength(1)
  })

  it('defaults an identical chart to Skip', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await type(
      '[data-testid="import-paste"]',
      '{title: Morning Light}\n{tempo: 72 bpm}\n[D]Rise and shine',
    )
    const review = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.reviewPaste'))
    await review?.trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="import-card"]').attributes('data-choice')).toBe('skip')
    expect(text()).toContain(t('import.sameChart'))
    expect(text()).toContain(t('import.nothingChosen'))
  })

  it('renders imported markup as text, never as HTML', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await type(
      '[data-testid="import-paste"]',
      '{title: <img src=x onerror=alert(1)>}\n[G]<script>alert(1)</script>',
    )
    const review = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.reviewPaste'))
    await review?.trigger('click')
    await app.settle()
    const show = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.showChart'))
    await show?.trigger('click')
    await app.settle()
    expect(document.querySelector('script')).toBeNull()
    expect(document.querySelector('img')).toBeNull()
    expect(text()).toContain('<script>alert(1)</script>')
  })
})

describe('Settings', () => {
  it('lists every notice and opens its full license text (B1.1 §6.4)', async () => {
    app = await libraryApp(LIBRARY, '/settings')
    const links = app.wrapper.get('[data-testid="notices"]').findAll('a')
    expect(links.map((link) => link.text())).toEqual(NOTICES.map(noticeLabel))
    expect(links.map((link) => link.text())).toContain('jszip 3.10.2 · MIT')
    expect(links.map((link) => link.text())).toContain('esbuild · MIT')
    expect(text()).not.toMatch(/ChordSheetJS|General Public License|source code/i)
    const current = app
    await links.find((link) => link.text() === 'dexie 4.4.7 · Apache-2.0')?.trigger('click')
    await vi.waitFor(
      () => {
        expect(current.wrapper.get('[data-testid="license-text"]').text()).toContain(
          'Apache License',
        )
      },
      { timeout: 4000 },
    )
  })

  it('opens each version of a package on its own page (§12 AM12)', async () => {
    for (const version of ['1.2.1', '2.1.1']) {
      app = await libraryApp(LIBRARY, '/settings')
      const current = app
      const link = current.wrapper
        .get('[data-testid="notices"]')
        .findAll('a')
        .find((candidate) => candidate.text() === `clsx ${version} · MIT`)
      await link?.trigger('click')
      await vi.waitFor(
        () => {
          expect(current.router.currentRoute.value.params.package).toBe(`clsx@${version}`)
          expect(current.wrapper.get('[data-testid="license-text"]').text()).toContain(
            'Luke Edwards',
          )
        },
        { timeout: 4000 },
      )
      expect(text()).toContain(`${version} · MIT`)
      app.close()
      app = null
    }
  })

  it('shows code with no version without a stray separator', async () => {
    app = await libraryApp(LIBRARY, '/settings/licenses/esbuild')
    await app.settle()
    expect(text()).toContain(format('settings.licenseTitle', { name: 'esbuild' }))
    expect(text()).not.toContain('· ·')
    expect(text()).not.toMatch(/(^|\s)· MIT/)
    expect(app.wrapper.get('[data-testid="license-text"]').text()).toContain('Evan Wallace')
  })
})

describe('a storage reconnect (AM8)', () => {
  it('keeps an open form and its typing while the gate is pending', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/edit`)
    await type('input[name="alternateTitle"]', 'Still here')
    app.readiness.library = 'unknown'
    await flushPromises()
    expect(
      (app.wrapper.get('input[name="alternateTitle"]').element as HTMLInputElement).value,
    ).toBe('Still here')
    app.readiness.library = 'complete'
    await app.settle()
    expect(
      (app.wrapper.get('input[name="alternateTitle"]').element as HTMLInputElement).value,
    ).toBe('Still here')
  })
})

function button(label: string) {
  return app?.wrapper.findAll('button').find((entry) => entry.text() === label)
}

function value(selector: string): string {
  return (app?.wrapper.get(selector).element as HTMLInputElement).value
}

describe('one account’s typing never lands in another’s songbook (AUTH-10)', () => {
  it('refuses a save from a form opened before the switch, and writes nothing to either', async () => {
    app = await libraryApp(LIBRARY, '/songs/new')
    await type('input[name="title"]', 'Typed for Alice')
    const bob = await app.switchTo(BOB)
    expect(app.library.session?.userId).toBe(BOB.id)
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(app.wrapper.get('[data-testid="save-status"]').attributes('data-state')).toBe('failed')
    const bobDb = (await bob.connection()).handle.db
    if (bobDb === null) throw new Error('closed')
    expect(await libraryTables(bobDb).songs.count()).toBe(0)
    expect(await libraryTables(bobDb).outbox.count()).toBe(0)
    expect(app.wrapper.find('[data-testid="save-status"]').text()).not.toContain(t('save.saved'))
  })

  it('remounts the open screen when the active library changes', async () => {
    app = await libraryApp(LIBRARY, '/songs/new', { shell: true })
    await type('input[name="title"]', 'Typed for Alice')
    await app.switchTo(BOB)
    const field = app.wrapper.find('input[name="title"]')
    expect(field.exists() ? (field.element as HTMLInputElement).value : '').toBe('')
  })
})

describe('Song form, when the song changes or a field is too long', () => {
  it('keeps the form and offers Export a Copy when the song is deleted elsewhere', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/edit`)
    await type('input[name="alternateTitle"]', 'Still mine')
    const current = await tables().songs.get(songId(1))
    if (current === undefined) throw new Error('missing')
    await tables().songs.put({ ...current, deletedAt: 9000 })
    await app.settle()
    expect(app.wrapper.find('[data-testid="deleted-elsewhere"]').exists()).toBe(true)
    expect(value('input[name="alternateTitle"]')).toBe('Still mine')
    expect(button(t('action.save'))?.attributes('disabled')).toBeDefined()
    expect(text()).not.toContain(t('song.notFound'))
  })

  it('creates no chart when only the title of a song without one changes', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(3)}/edit`)
    await type('input[name="title"]', 'Bob’s Other Song')
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect((await tables().songs.get(songId(3)))?.title).toBe('Bob’s Other Song')
    expect(await tables().arrangements.where('songId').equals(songId(3)).count()).toBe(0)
  })

  it('marks a tag longer than 60 characters and saves nothing', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/edit`)
    await type('input[name="newTags"]', 'x'.repeat(61))
    const outbox = await tables().outbox.count()
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(app.wrapper.get('input[name="newTags"]').attributes('aria-invalid')).toBe('true')
    expect(text()).toContain(t('form.error.tooLong'))
    expect(await tables().outbox.count()).toBe(outbox)
  })
})

describe('Song screen, when another window changes the chart', () => {
  it('checks a rename against the chart as it was when the dialog opened', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}`)
    await chooseSongAction(t('action.renameArrangement'))
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    if (input === null) throw new Error('no dialog')
    // Another window changes the chart while the dialog is open.
    const id = '60000000-0000-4000-8000-000000000001'
    const current = await tables().arrangements.get(id)
    if (current === undefined) throw new Error('missing')
    await tables().arrangements.put({ ...current, localRev: (current.localRev ?? 0) + 1 })
    await app.settle()
    input.value = 'Acoustic'
    input.dispatchEvent(new Event('input'))
    input.form?.requestSubmit()
    await app.settle()
    expect(text()).toContain(t('song.changedElsewhere'))
    expect((await tables().arrangements.get(id))?.name).toBe('Original')
  })
})

async function paste(chart: string): Promise<void> {
  await type('[data-testid="import-paste"]', chart)
  await button(t('action.reviewPaste'))?.trigger('click')
  await app?.settle()
}

describe('Import review: language, held cards and targets', () => {
  it('shows a Spanish import under the Spanish filter (AM2)', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await paste('{title: Luz del Alba}\n{meta: language es}\n[G]Luz del alba')
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    await app.router.push('/library?lang=es')
    await app.settle()
    const rows = app.wrapper.findAll('[data-testid="song-row"]').map((row) => row.text())
    expect(rows.some((row) => row.includes('Luz del Alba'))).toBe(true)
    expect(rows.some((row) => row.includes('Morning Light'))).toBe(false)
    expect(text()).toContain(t('form.languageSpanish'))
  })

  it('holds the import while a card has an edit its chart can’t take', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await paste('{title: Luz}\n[G]Luz')
    await app.wrapper.get('[data-testid="import-key"]').setValue('G}')
    await app.settle()
    expect(text()).toContain(t('import.flag.invalidEdit'))
    expect(app.wrapper.get('[data-testid="import-commit"]').attributes('aria-disabled')).toBe(
      'true',
    )
  })

  it('offers every song as a target, and marks a target deleted meanwhile', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await paste('{title: Something New}\n[G]New')
    const card = app.wrapper.get('[data-testid="import-card"]')
    const radios = card.findAll('input[type="radio"]')
    await radios[1]?.setValue(true)
    await app.settle()
    const options = card
      .findAll('select')
      .at(-1)
      ?.findAll('option')
      .map((option) => option.text())
    expect(options).toEqual(['Bob’s Song', 'Corazón Abierto', 'Morning Light'])
    const target = await tables().songs.get(songId(3))
    if (target === undefined) throw new Error('missing')
    await tables().songs.put({ ...target, deletedAt: 9000 })
    await app.settle()
    expect(app.wrapper.find('[data-testid="target-gone"]').exists()).toBe(true)
    expect(app.wrapper.get('[data-testid="import-commit"]').attributes('aria-disabled')).toBe(
      'true',
    )
  })
})

describe('a real storage close and reopen (AM8)', () => {
  async function reopen(): Promise<void> {
    const handle = app?.library.access()?.library()
    if (handle === null || handle === undefined) throw new Error('closed')
    handle.suspend()
    await app?.settle()
    handle.resume()
    await app?.settle()
  }

  it('keeps a form’s typing and the same search index', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/edit`)
    const index = app.library.index()
    expect(index).not.toBeNull()
    await type('input[name="alternateTitle"]', 'Still here')
    await reopen()
    expect(value('input[name="alternateTitle"]')).toBe('Still here')
    expect(app.library.index()).toBe(index)
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect((await tables().songs.get(songId(1)))?.alternateTitle).toBe('Still here')
  })

  it('keeps an import under review', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await paste('{title: Luz}\n[G]Luz')
    await reopen()
    expect(app.wrapper.findAll('[data-testid="import-card"]')).toHaveLength(1)
  })
})

describe('Library search focus and a switch mid-build', () => {
  it('keeps focus in the search box without changing the URL', async () => {
    app = await libraryApp(
      [song(1, { title: 'Red Box' }), song(2, { title: 'Paper' })],
      '/library',
      { shell: true },
    )
    const input = app.wrapper.get('[data-testid="library-search"]')
    ;(input.element as HTMLInputElement).focus()
    await input.setValue('box')
    await vi.waitFor(() => {
      expect(app?.wrapper.findAll('[data-song]')).toHaveLength(1)
    })
    await app.settle()
    expect(app.router.currentRoute.value.fullPath).toBe('/library')
    expect(document.activeElement).toBe(input.element)
  })

  it(
    'builds the new account’s index when a switch lands mid-build',
    { timeout: 30_000 },
    async () => {
      // Multiple arrangement pages yield to the browser during index build, so indexReady is still
      // false when the switch lands right after lists arrive.
      const many = Array.from({ length: 250 }, (_, i) => [
        song(i + 100),
        chart(i + 100, i + 100, `[G]Line ${i}`),
      ]).flat()
      app = await libraryApp(many, '/library', { settle: false })
      while (app.library.lists === null) await new Promise((resolve) => setTimeout(resolve, 0))
      expect(app.library.indexReady).toBe(false)
      await app.switchTo(BOB, [song(40, { title: 'Bob Only' }), chart(40, 40, '[G]Bob sings')])
      const deadline = Date.now() + 10_000
      while (!app.library.indexReady && Date.now() < deadline) await app.settle()
      expect(app.library.indexReady).toBe(true)
      expect(app.library.index()?.ids()).toEqual([songId(40)])
    },
  )
})

describe('edits and dialogs stay with the chart they were opened for', () => {
  const TWO_CHARTS = [
    song(7, { title: 'Two Charts' }),
    chart(71, 7, '{title: Two Charts}\n{artist: First}\n[G]One', 'Original'),
    chart(72, 7, '{title: Two Charts}\n{artist: Second}\n[A]Two', 'Acoustic'),
    chart(73, 7, '{title: Two Charts}\n[D]Three', 'Live'),
  ]
  const chartId = (i: number) => `60000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`

  it('never moves edits onto another chart when the one being edited is deleted', async () => {
    app = await libraryApp(TWO_CHARTS, `/songs/${songId(7)}/edit?arrangement=${chartId(72)}`)
    expect(value('input[name="artists.0"]')).toBe('Second')
    await type('input[name="artists.0"]', 'Edited')
    const doomed = await tables().arrangements.get(chartId(72))
    if (doomed === undefined) throw new Error('missing')
    await tables().arrangements.put({ ...doomed, deletedAt: 9000 })
    await app.settle()
    expect(text()).toContain(t('form.chartDeletedElsewhere'))
    expect(value('input[name="artists.0"]')).toBe('Edited')
    expect(button(t('action.save'))?.attributes('disabled')).toBeDefined()
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect((await tables().arrangements.get(chartId(71)))?.source).toBe(
      '{title: Two Charts}\n{artist: First}\n[G]One',
    )
  })

  it('says a stale edit link has no song, rather than that one was deleted', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(99)}/edit`)
    expect(text()).toContain(t('song.notFound'))
    expect(app.wrapper.find('[data-testid="deleted-elsewhere"]').exists()).toBe(false)
  })

  it('deletes only the arrangement the dialog was opened for', async () => {
    app = await libraryApp(TWO_CHARTS, `/songs/${songId(7)}?arrangement=${chartId(72)}`)
    await chooseSongAction(t('action.deleteArrangement'))
    expect(document.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull()
    // Another window deletes it first; the open dialog has nothing left to confirm.
    const doomed = await tables().arrangements.get(chartId(72))
    if (doomed === undefined) throw new Error('missing')
    await tables().arrangements.put({ ...doomed, deletedAt: 9000 })
    await app.settle()
    expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull()
    expect((await tables().arrangements.get(chartId(71)))?.deletedAt ?? null).toBeNull()
    expect((await tables().arrangements.get(chartId(73)))?.deletedAt ?? null).toBeNull()
  })

  it('keeps a typed title and takes text still being typed when Import is pressed', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await paste('[G]Luz del alva')
    const card = app.wrapper.get('[data-testid="import-card"]')
    await card.get('[data-testid="import-title"]').setValue('Luz del Alba')
    await button(t('action.editChartText'))?.trigger('click')
    await app.settle()
    // Typed, then Import at once: no pause, no blur.
    const box = card.get('textarea')
    ;(box.element as HTMLTextAreaElement).value = '[G]Luz del alba'
    await box.trigger('input')
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    const saved = (await tables().songs.toArray()).find((entry) => entry.title === 'Luz del Alba')
    expect(saved).toBeDefined()
    const arrangement = await tables()
      .arrangements.where('songId')
      .equals(saved?.id ?? '')
      .first()
    expect(arrangement?.source).toBe('[G]Luz del alba')
  })
})

describe('the switch dialog after a B2 write (PLAN §11, AM16)', () => {
  async function openSwitch(): Promise<Element> {
    await app?.router.push('/settings')
    await app?.settle()
    if (app === null) throw new Error('no app')
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    await app.settle()
    await app.wrapper.get('[data-testid="account-notice"]').get('button').trigger('click')
    await app.settle()
    const dialog = document.querySelector('[data-testid="switch-dialog"]')
    if (dialog === null) throw new Error('no dialog')
    return dialog
  }

  it('counts the edit, and Export Songs First prepares the charts', async () => {
    app = await libraryApp(LIBRARY, '/library')
    await app.wrapper.findAll('[data-testid="song-row"]')[0]?.get('[aria-pressed]').trigger('click')
    await app.settle()
    expect(app.account.outbox).toBe(1)
    const dialog = await openSwitch()
    expect(dialog.textContent).toContain(format('account.switch.unsynced', { owner: ALICE.email }))
    const panel = dialog.querySelector<HTMLElement>('[data-testid="export-panel"]')
    expect(panel?.dataset.label).toBe(t('export.songsFirst'))
    panel?.querySelector('button')?.click()
    await app.settle()
    expect(panel?.dataset.state).toBe('ready')
  })

  it('says plainly when there is no chart to export', async () => {
    app = await libraryApp([song(3, { title: 'Bob’s Song' })], '/library')
    await app.wrapper.findAll('[data-testid="song-row"]')[0]?.get('[aria-pressed]').trigger('click')
    await app.settle()
    const dialog = await openSwitch()
    const panel = dialog.querySelector<HTMLElement>('[data-testid="export-panel"]')
    panel?.querySelector('button')?.click()
    await app.settle()
    expect(panel?.dataset.state).toBe('nothing')
    expect(dialog.textContent).toContain(t('export.nothing'))
  })

  it.each(['song', 'arrangement'] as const)(
    'distinguishes a blocked switch archive (%s) from a genuinely chartless library',
    async (type) => {
      const item = chart(1, 1, '')
      app = await libraryApp([song(1, { title: 'Local item' }), item])
      await app.wrapper.get('[data-testid="song-row"] [aria-pressed]').trigger('click')
      const { arrangements, outbox } = tables()
      await app.settle()
      const dialog = await openSwitch()
      const row = (await outbox.toArray()).find((entry) => entry.entityType === 'song')
      if (!row?.seq) throw new Error('Missing pending edit')
      if (type === 'song') await outbox.update(row.seq, { userId: BOB.id })
      else await arrangements.update(item.id, { libraryId: BOB.library })
      const before = await outbox.toArray()
      const panel = dialog.querySelector<HTMLElement>('[data-testid="export-panel"]')
      if (!panel) throw new Error('Missing switch export')
      panel.querySelector('button')?.click()
      await vi.waitFor(() => {
        expect(panel.dataset.state).toBe('failed')
      })
      expect(panel.textContent).toContain(t('export.failed'))
      expect(panel.textContent).not.toContain(t('export.nothing'))
      expect(await outbox.toArray()).toEqual(before)
      if (type === 'song') await outbox.update(row.seq, { userId: ALICE.id })
      else await arrangements.update(item.id, { libraryId: ALICE.library })
      panel.querySelector('button')?.click()
      await vi.waitFor(() => {
        expect(panel.dataset.state).toBe('ready')
      })
    },
  )
})

describe('notices and edited text after a later change', () => {
  it.each(['single', 'form', 'cached'])(
    'refuses disputed %s output, retaining the original draft (I8-6)',
    async (surface) => {
      const item = chart(1, 1, 'Private contents')
      const id = songId(1)
      app = await libraryApp(
        [song(1, { title: 'Inventory' }), item],
        `/songs/${id}${surface === 'form' ? '/edit' : ''}`,
      )
      const download = await import('@/export/download')
      const save = vi.spyOn(download, 'saveFile').mockImplementation(() => undefined)
      const panel = () => document.querySelector<HTMLElement>('[data-testid="export-panel"]')
      try {
        if (surface === 'form') await type('input[name="alternateTitle"]', 'Keep this')
        if (surface === 'cached') {
          await chooseSongAction(t('export.plainText'))
          await vi.waitFor(() => {
            expect(panel()?.dataset.state).toBe('ready')
          })
        }
        const { outbox } = tables()
        const seq = await outbox.add({
          ...app.enrolled.session,
          userId: BOB.id,
          opId: crypto.randomUUID(),
          entityType: 'arrangement',
          entityId: item.id,
          mutation: { op: 'delete' },
          baseRevision: 1,
          attempts: 0,
          createdAt: 1,
          status: 'pending',
        })
        if (surface === 'form') {
          await button(t('action.exportCopy'))?.trigger('click')
        } else if (surface === 'cached') {
          panel()?.querySelector('button')?.click()
        } else await chooseSongAction(t('export.chordpro'))
        await vi.waitFor(() => {
          expect(text()).toContain(
            t(surface === 'cached' ? 'export.revalidationFailed' : 'export.failed'),
          )
        })
        expect(save).not.toHaveBeenCalled()
        await outbox.update(seq, { userId: ALICE.id })
        if (surface === 'form') {
          await button(t('action.exportCopy'))?.trigger('click')
          await vi.waitFor(() => {
            expect(save).toHaveBeenCalledOnce()
          })
          expect(await save.mock.calls[0]?.[0].blob.text()).toContain('Keep this')
        } else {
          await chooseSongAction(t('export.chordpro'))
          await vi.waitFor(() => {
            expect(panel()?.dataset.state).toBe('ready')
          })
        }
      } finally {
        save.mockRestore()
      }
    },
  )

  it('shows only the deletion notice when a failed save is followed by a deletion', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/edit`)
    await type('input[name="alternateTitle"]', 'Mine')
    const current = await tables().songs.get(songId(1))
    if (current === undefined) throw new Error('missing')
    await tables().songs.put({
      ...current,
      title: 'Elsewhere',
      localRev: (current.localRev ?? 0) + 1,
    })
    await app.wrapper.get('[data-testid="song-form"]').trigger('submit')
    await app.settle()
    expect(text()).toContain(t('form.changed'))
    const latest = await tables().songs.get(songId(1))
    if (latest === undefined) throw new Error('missing')
    await tables().songs.put({ ...latest, deletedAt: 9000 })
    await app.settle()
    expect(text()).toContain(t('form.deletedElsewhere'))
    expect(text()).not.toContain(t('form.changed'))
    expect(button(t('action.tryAgain'))).toBeUndefined()
    const copies = app.wrapper
      .findAll('button')
      .filter((entry) => entry.text() === t('action.exportCopy'))
    expect(copies).toHaveLength(1)
  })

  it('keeps an edited card’s text when its format is offered again only after Start Over', async () => {
    app = await libraryApp(LIBRARY, '/import')
    await paste('Verse 1:\nG     C\nLuz del alba')
    await button(t('action.editChartText'))?.trigger('click')
    await app.settle()
    const card = app.wrapper.get('[data-testid="import-card"]')
    await card.get('textarea').setValue('{title: Luz}\n[G]Luz del [C]alba')
    // The pause has passed once the card reads its title from the new text.
    await vi.waitFor(() => {
      expect((card.get('[data-testid="import-title"]').element as HTMLInputElement).value).toBe(
        'Luz',
      )
    })
    expect(card.get('select').attributes('disabled')).toBeDefined()
    expect(text()).toContain(t('import.editedNote'))
    await button(t('action.resetChartText'))?.trigger('click')
    await app.settle()
    expect(card.get('select').attributes('disabled')).toBeUndefined()
  })
})

describe('batch export', () => {
  it.each(['en', 'es'] as const)(
    'does not label isolated files as missing charts in %s',
    async (locale) => {
      const item = chart(1, 1, '')
      app = await libraryApp([
        song(1, { title: 'First item' }),
        item,
        song(2, { title: 'Other item' }),
        chart(2, 2, ''),
      ])
      setActiveLocale(locale)
      await app.settle()
      await button(localized('library.select'))?.trigger('click')
      const rows = app.wrapper.findAll('[data-testid="song-row"]')
      const box = (index: number) =>
        rows.find((row) => row.attributes('data-song') === songId(index))?.get('[role="checkbox"]')
      await box(1)?.trigger('click')
      const { outbox } = tables()
      await outbox.add({
        ...app.enrolled.session,
        userId: BOB.id,
        opId: crypto.randomUUID(),
        entityType: 'arrangement',
        entityId: item.id,
        baseRevision: 1,
        status: 'pending',
        attempts: 0,
        createdAt: 1,
        mutation: { op: 'delete' },
      })
      const prepare = async (state: string) => {
        const panel = app?.wrapper.get('[data-testid="batch-export"] [data-testid="export-panel"]')
        await panel?.get('button').trigger('click')
        await vi.waitFor(() => {
          expect(panel?.attributes('data-state')).toBe(state)
        })
      }
      await prepare('failed')
      expect(text()).toContain(localized('export.failed'))
      expect(text()).not.toContain(localized('export.nothing'))
      await box(2)?.trigger('click')
      await prepare('failed')
      expect(text()).toContain(localized('export.failed'))
      expect(app.wrapper.get('[data-testid="batch-export"]').text()).not.toContain('First item')
      expect(await outbox.count()).toBe(1)
      await box(1)?.trigger('click')
      await prepare('ready')
    },
  )

  it('drops the “left out” line when the selection changes', async () => {
    app = await libraryApp(LIBRARY, '/library')
    await button(t('library.select'))?.trigger('click')
    await app.settle()
    const rows = app.wrapper.findAll('[data-testid="song-row"]')
    const chartless = rows.find((row) => row.text().includes('Bob’s Song'))
    await chartless?.get('[role="checkbox"]').trigger('click')
    const other = rows.find((row) => row.text().includes('Morning Light'))
    await other?.get('[role="checkbox"]').trigger('click')
    await app.settle()
    app.wrapper.get('[data-testid="export-panel"]').get('button').element.click()
    await app.settle()
    expect(text()).toContain(format('export.leftOut', { titles: 'Bob’s Song' }))
    await chartless?.get('[role="checkbox"]').trigger('click')
    await app.settle()
    expect(text()).not.toContain(format('export.leftOut', { titles: 'Bob’s Song' }))
  })
})

describe('changes made while an earlier one is pending', () => {
  it('saves a key typed while edited chart text is still waiting for its pause', async () => {
    app = await libraryApp([], '/import')
    await paste('{title: Luz}\n{key: G}\n[G]Original')
    await button(t('action.showChart'))?.trigger('click')
    await button(t('action.editChartText'))?.trigger('click')
    await app.settle()
    const card = app.wrapper.get('[data-testid="import-card"]')
    const preview = () => card.get('[data-testid="chart"]').text()
    await card.get('textarea').setValue('{title: Luz}\n{key: G}\n[G]Corrected')
    // An ordering step, not a wait for an outcome: the Key edit lands inside the text's 300 ms
    // pause, while the card still shows the chart as it was.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(preview()).toContain('Original')
    await card.get('[data-testid="import-key"]').setValue('A')
    await vi.waitFor(() => {
      expect(preview()).toContain('Corrected')
    })
    // Waits out the rest of the text's pause: a late commit of the text must not undo the Key.
    await new Promise((resolve) => setTimeout(resolve, 200))
    await app.wrapper.get('[data-testid="import-commit"]').trigger('click')
    await app.settle()
    expect((await tables().arrangements.toArray())[0]?.source).toBe(
      '{title: Luz}\n{key: A}\n[G]Corrected',
    )
  })

  it('never shows a “left out” line from a selection changed while preparing', async () => {
    app = await libraryApp([
      song(1, { title: 'Has chart' }),
      chart(1, 1, '{title: Has chart}\n[G]One'),
      song(2, { title: 'No chart' }),
    ])
    const live = await import('@/db/library/live')
    const read = live.readSongExport
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let started: () => void = () => undefined
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    const delayed = vi.spyOn(live, 'readSongExport').mockImplementationOnce(async (...args) => {
      started()
      await held
      return read(...args)
    })
    await button(t('library.select'))?.trigger('click')
    await app.settle()
    const box = (title: string) =>
      app?.wrapper
        .findAll('[data-testid="song-row"]')
        .find((row) => row.text().includes(title))
        ?.get('[role="checkbox"]')
    await box('Has chart')?.trigger('click')
    await box('No chart')?.trigger('click')
    await app.settle()
    app.wrapper.get('[data-testid="export-panel"]').get('button').element.click()
    await reading
    await box('No chart')?.trigger('click')
    await app.settle()
    release()
    await delayed.mock.results[0]?.value
    delayed.mockRestore()
    await app.settle()
    expect(text()).not.toContain(format('export.leftOut', { titles: 'No chart' }))
  })

  it('cancels the search debounce on route leave so a slow song navigation is never aborted', async () => {
    app = await libraryApp(LIBRARY, '/library')
    // Simulate a lazy SongView chunk load slower than SongList's 120ms search debounce.
    app.router.beforeResolve(async (to) => {
      if (to.name === 'song') {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    })
    // Trigger search input directly without settle() so the 120ms debounce is guaranteed pending.
    await app.wrapper.get('[data-testid="library-search"]').setValue('Amazing')
    const failure = await app.router.push(`/songs/${songId(1)}`)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await app.settle()
    expect(failure).toBeUndefined()
    expect(app.router.currentRoute.value.path).toBe(`/songs/${songId(1)}`)
    expect(app.router.currentRoute.value.query).toEqual({})
  })

  it('flushes pending search typing and clearing when another filter or sort changes within 120ms', async () => {
    app = await libraryApp(
      [
        song(1, { title: 'Amazing Grace', isFavorite: true }),
        song(2, { title: 'Morning Song', isFavorite: true }),
        song(3, { title: 'Evening Hymn', isFavorite: false }),
      ],
      '/library',
    )
    // Typing then changing sort within 120ms preserves both search text and new sort.
    await app.wrapper.get('[data-testid="filters-trigger"]').trigger('click')
    await app.settle()
    await app.wrapper.get('[data-testid="library-search"]').setValue('Morning')
    const sortSelect = document.querySelector<HTMLSelectElement>('#library-sort')
    if (sortSelect === null) throw new Error('missing #library-sort')
    sortSelect.value = 'recent'
    sortSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 160))
    await app.settle()
    expect(value('[data-testid="library-search"]')).toBe('Morning')
    expect(app.router.currentRoute.value.query).toEqual({})
    expect(sortSelect.value).toBe('recent')
    expect(app.wrapper.get('[data-testid="song-sort-label"]').text()).toBe(t('library.sort.recent'))
    expect(app.wrapper.findAll('[data-testid="song-row"]').map((r) => r.text())).toEqual([
      expect.stringContaining('Morning Song'),
    ])

    // Clearing the search then toggling Favorites within 120ms clears q and shows both favorites.
    await app.wrapper.get('[data-testid="library-search"]').setValue('')
    await app.wrapper.get('[data-testid="filter-favorites"]').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 160))
    await app.settle()
    expect(value('[data-testid="library-search"]')).toBe('')
    expect(app.router.currentRoute.value.query.q).toBeUndefined()
    expect(app.router.currentRoute.value.query.fav).toBe('1')
    const rows = app.wrapper.findAll('[data-testid="song-row"]').map((r) => r.text())
    expect(rows).toHaveLength(2)
  })

  it('cancels a pending search debounce and resyncs input on a same-route Library reset', async () => {
    app = await libraryApp(LIBRARY, '/library?fav=1')
    await app.wrapper.get('[data-testid="library-search"]').setValue('Morning')
    await app.router.push('/library')
    await new Promise((resolve) => setTimeout(resolve, 160))
    await app.settle()
    expect(app.router.currentRoute.value.fullPath).toBe('/library')
    expect(value('[data-testid="library-search"]')).toBe('')
  })
})
