import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { format, t } from '@/copy/en'
import { libraryTables } from '@/db/records'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

/** B2 screens on a real enrolled library (PLAN.md §6, §7, §17 AM2, AM3, AM6, AM8, AM10). */
let app: LibraryApp | null = null
afterEach(() => {
  app?.close()
  app = null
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

const LIBRARY = [
  song(1, { title: 'Corazón Abierto', language: 'es' }),
  chart(1, 1, '{title: Corazón Abierto}\n{artist: Ana Ruiz}\n{key: G}\n[G]Te doy mi co[C]razón'),
  song(2, { title: 'Morning Light', isDraft: true }),
  chart(2, 2, '{title: Morning Light}\n{tempo: 72 bpm}\n[D]Rise and shine'),
  song(3, { title: 'Bob’s Song' }),
]

describe('Library', () => {
  it('lists songs with their count, artist and key, and searches lyrics without accents', async () => {
    app = await libraryApp(LIBRARY)
    expect(app.wrapper.get('[data-testid="song-count"]').text()).toBe(
      format('library.count.other', { count: 3 }),
    )
    expect(app.wrapper.findAll('[data-testid="song-row"]')).toHaveLength(3)
    expect(text()).toContain('Ana Ruiz · G')
    await type('[data-testid="library-search"]', 'corazon doy')
    await new Promise((resolve) => setTimeout(resolve, 150))
    await app.settle()
    const rows = app.wrapper.findAll('[data-testid="song-row"]')
    expect(rows.map((row) => row.attributes('data-song'))).toEqual([songId(1)])
  })

  it('shows the approved search empty state, and Clear Search brings the list back', async () => {
    app = await libraryApp(LIBRARY)
    await type('[data-testid="library-search"]', 'zzzz')
    await new Promise((resolve) => setTimeout(resolve, 150))
    await app.settle()
    expect(text()).toContain(format('empty.search.headline', { query: 'zzzz' }))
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

  it('locks Drafts to drafts and filters Library by status', async () => {
    app = await libraryApp(LIBRARY, '/drafts')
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
    const remove = app.wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.deleteSong'))
    await remove?.trigger('click')
    await app.settle()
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
  it('shows the GPL notice, the source offer and the full license text', async () => {
    app = await libraryApp(LIBRARY, '/settings')
    expect(text()).toContain(t('settings.gplNotice'))
    expect(app.wrapper.get('[data-testid="source-offer"]').text()).toContain('three years')
    await app.wrapper.get('[data-testid="gpl-link"]').trigger('click')
    await app.settle()
    expect(app.wrapper.get('[data-testid="license-text"]').text()).toContain(
      'GNU GENERAL PUBLIC LICENSE',
    )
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
