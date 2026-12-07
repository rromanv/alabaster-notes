// Dexie looks for a global indexedDB when it loads; it must be in place before any app module.
import 'fake-indexeddb/auto'

import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { mount } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import ChordPalette from '@/components/editor/ChordPalette.vue'
import SaveStatus from '@/components/editor/SaveStatus.vue'
import SectionsPanel from '@/components/editor/SectionsPanel.vue'
import SourceIssues from '@/components/editor/SourceIssues.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import { format, t } from '@/copy/en'
import { localRevOf } from '@/db/library/records'
import { libraryTables } from '@/db/records'
import { chartProblems } from '@/editor/source/lint'
import { recoveryFor, resetUnsaved } from '@/editor/unsaved'
import { positionAt } from '@/editor/visual/serialize'
import { parseChart } from '@/music'

import { ALICE, BOB } from '../support/fake-api'
import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

/** The chart editor's screens and parts (B3 PLAN.md §13.2), on a real enrolled library. */
beforeAll(() => {
  // jsdom has no `execCommand` or range geometry, which ProseMirror and CodeMirror call when
  // they focus and draw a selection.
  Object.assign(document, { execCommand: () => false })
  const empty = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }
  Object.assign(Range.prototype, {
    getClientRects: () => Object.assign([], { item: () => null }),
    getBoundingClientRect: () => ({ ...empty, toJSON: () => empty }),
  })
})

let app: LibraryApp | null = null
afterEach(() => {
  app?.close()
  app = null
  resetUnsaved()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const ARRANGEMENT = '60000000-0000-4000-8000-000000000001'
/** Where song 1's lyric line starts, after `[G]`. */
const LYRIC = '{title: Corazón Abierto}\n{key: G}\n[G]'.length
const LIBRARY = [
  song(1, { title: 'Corazón Abierto', language: 'es' }),
  chart(1, 1, '{title: Corazón Abierto}\n{key: G}\n[G]Te doy mi co[C]razón'),
  song(3, { title: 'Bob’s Song' }),
]

function tables() {
  const db = app?.library.access()?.library()?.db
  if (db === null || db === undefined) throw new Error('closed')
  return libraryTables(db)
}

/** The live Tiptap editor, once its chunk has loaded. */
async function visualEditor(): Promise<Editor> {
  let found: Editor | undefined
  await vi.waitFor(() => {
    const root = document.querySelector<HTMLElement & { editor?: Editor }>('.ce-visual')
    found = root?.editor
    if (found === undefined) throw new Error('no editor yet')
  })
  if (found === undefined) throw new Error('no editor')
  return found
}

function typeAt(editor: Editor, offset: number, text: string): void {
  const pos = positionAt(editor.state.doc, offset)
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos))),
  )
  const { from, to } = editor.state.selection
  editor.view.dispatch(editor.state.tr.insertText(text, from, to))
}

async function saved(): Promise<void> {
  await vi.waitFor(
    () => {
      const status = document.querySelector('[data-testid="save-status"]')
      if (status?.getAttribute('data-state') !== 'saved') throw new Error('not saved yet')
    },
    { timeout: 4000 },
  )
}

describe('the chart editor', () => {
  it('saves typing in Visual to the arrangement, and says so only once it has', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    const source = '{title: Corazón Abierto}\n{key: G}\n[G]Te doy mi co[C]razón'
    typeAt(editor, source.length, ' abierto')
    await nextTick()
    expect(document.querySelector('[data-testid="save-status"]')?.textContent).toContain(
      t('save.unsavedShort'),
    )
    await saved()
    const stored = await tables().arrangements.get(ARRANGEMENT)
    expect(stored?.source).toBe(`${source} abierto`)
    expect(document.querySelector('[data-testid="save-status"]')?.textContent).toContain(
      t('save.saved'),
    )
  })

  it('retries a failed write and then says Saved', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    let failOnce = true
    tables().arrangements.hook('updating', () => {
      if (failOnce) {
        failOnce = false
        throw new Error('disk hiccup')
      }
      return undefined
    })
    typeAt(editor, LYRIC, 'x')
    await vi.waitFor(
      () => {
        const status = document.querySelector('[data-testid="save-status"]')
        if (status?.getAttribute('data-state') !== 'failed') throw new Error('not failed yet')
      },
      { timeout: 4000 },
    )
    expect(document.body.textContent).toContain(t('save.failed'))
    await vi.waitFor(
      () => {
        const status = document.querySelector('[data-testid="save-status"]')
        if (status?.getAttribute('data-state') !== 'saved') throw new Error('not saved yet')
      },
      { timeout: 6000 },
    )
  }, 15_000)

  it('starts a chart-less song from its title line and creates the chart on the first change', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(3)}/chart`)
    const editor = await visualEditor()
    expect(await tables().arrangements.where('songId').equals(songId(3)).count()).toBe(0)
    typeAt(editor, '{title: Bob’s Song}\n'.length, '[G]')
    // `[` opens the palette's chord field instead of typing (§6.2): type words instead.
    typeAt(editor, '{title: Bob’s Song}\n'.length, 'Hola')
    await saved()
    const created = await tables().arrangements.where('songId').equals(songId(3)).toArray()
    expect(created.map((entry) => entry.source)).toEqual(['{title: Bob’s Song}\nHola'])
    expect(app.router.currentRoute.value.query.arrangement).toBe(created[0]?.id)
  })

  it('opens a chart with custom formatting in Source, with the approved notice', async () => {
    app = await libraryApp(
      [song(1, { title: 'Luz' }), chart(1, 1, '{title: Luz}\n{new_page}\n{foo: bar}\n[G]Hola')],
      `/songs/${songId(1)}/chart`,
    )
    await vi.waitFor(() => {
      if (document.querySelector('[data-testid="source-editor"]') === null)
        throw new Error('no source')
    })
    expect(document.querySelector('[data-testid="editor-notice"]')?.textContent).toContain(
      t('editor.customFormatting'),
    )
  })

  it('pauses on another window’s chart and keeps both with Save as New Arrangement', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'mine ')
    const current = await tables().arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('missing')
    await tables().arrangements.put({
      ...current,
      source: 'theirs',
      localRev: localRevOf(current) + 1,
    })
    await app.settle()
    await vi.waitFor(() => {
      if (document.querySelector('[data-testid="editor-conflict"]') === null)
        throw new Error('no banner')
    })
    expect(document.body.textContent).toContain(t('editor.changedElsewhere'))
    const button = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="editor-conflict"] button'),
    ].find((entry) => entry.textContent.trim() === t('action.saveAsArrangement'))
    button?.click()
    await app.settle()
    const all = await tables().arrangements.where('songId').equals(songId(1)).toArray()
    expect(all.map((entry) => entry.source).sort()).toEqual(
      ['theirs', '{title: Corazón Abierto}\n{key: G}\n[G]mine Te doy mi co[C]razón'].sort(),
    )
    expect(document.querySelector('[data-testid="editor-conflict"]')).toBeNull()
  })

  it('asks before leaving a chart that couldn’t be saved', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    tables().arrangements.hook('updating', () => {
      throw new Error('not now')
    })
    typeAt(editor, LYRIC, 'unsaved ')
    void app.router.push('/settings')
    await vi.waitFor(
      () => {
        if (document.querySelector('[data-testid="confirm-dialog"]') === null)
          throw new Error('no dialog')
      },
      { timeout: 8000 },
    )
    expect(document.querySelector('[data-testid="confirm-dialog"]')?.textContent).toContain(
      t('confirm.leave.title'),
    )
    expect(app.router.currentRoute.value.path).toBe(`/songs/${songId(1)}/chart`)
  }, 15_000)

  it('saves open charts before a switch, and names one that couldn’t be saved (§18 AM2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    tables().arrangements.hook('updating', () => {
      throw new Error('not now')
    })
    typeAt(editor, LYRIC, 'unsaved ')
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    const pinia = getActivePinia()
    if (pinia === undefined) throw new Error('no pinia')
    const dialog = mount(SwitchAccountDialog, {
      props: { open: true },
      global: { plugins: [pinia] },
      attachTo: document.body,
    })
    await vi.waitFor(
      () => {
        const shown = document.querySelector('[data-testid="switch-dialog"]')
        if (
          shown?.textContent.includes(
            format('switch.unsavedChart', { title: 'Corazón Abierto' }),
          ) !== true
        ) {
          throw new Error('not named yet')
        }
      },
      { timeout: 8000 },
    )
    expect(document.querySelector('[data-testid="switch-export-chart"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="switch-checking"]')).toBeNull()
    dialog.unmount()
  }, 15_000)

  it('keeps text from a switch made elsewhere for its owner only, and offers it back', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    tables().arrangements.hook('updating', () => {
      throw new Error('not now')
    })
    typeAt(editor, LYRIC, 'kept ')
    const bob = await app.switchTo(BOB)
    expect(
      recoveryFor({ userId: BOB.id, libraryId: BOB.library }, songId(1), ARRANGEMENT),
    ).toBeUndefined()
    expect(
      recoveryFor({ userId: ALICE.id, libraryId: ALICE.library }, songId(1), ARRANGEMENT)?.text,
    ).toBe('{title: Corazón Abierto}\n{key: G}\n[G]kept Te doy mi co[C]razón')
    const bobDb = (await bob.connection()).handle.db
    if (bobDb === null) throw new Error('closed')
    expect(await libraryTables(bobDb).arrangements.count()).toBe(0)
    expect(await libraryTables(bobDb).outbox.count()).toBe(0)
  })
})

describe('Song screen', () => {
  it('offers Edit Chart, and says how to add a chart when there is none', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(3)}`)
    expect(app.wrapper.text()).toContain(t('song.noChart'))
    const link = app.wrapper.get('[data-testid="edit-chart"]')
    expect(link.text()).toBe(t('action.editChart'))
    expect(link.attributes('href')).toBe(`/songs/${songId(3)}/chart`)
  })
})

describe('editor parts', () => {
  function withPinia() {
    const pinia = createPinia()
    setActivePinia(pinia)
    return { global: { plugins: [pinia] } }
  }

  it('SaveStatus says nothing until a save, and every state after', () => {
    const idle = mount(SaveStatus, { props: { state: { kind: 'idle' }, online: true } })
    expect(idle.text()).toBe('')
    const cases = [
      [{ kind: 'saved' }, true, t('save.saved')],
      [{ kind: 'saved' }, false, t('save.savedOnDevice')],
      [{ kind: 'unsaved' }, true, t('save.unsavedShort')],
      [{ kind: 'saving' }, true, t('save.saving')],
      [{ kind: 'failed', reason: 'failed' }, true, t('save.failed')],
      [{ kind: 'failed', reason: 'storage-full' }, true, t('form.storageFull')],
      [{ kind: 'failed', reason: 'invalid' }, true, t('editor.tooLong')],
      [{ kind: 'switched' }, true, t('editor.switched')],
    ] as const
    for (const [state, online, line] of cases) {
      const wrapper = mount(SaveStatus, { props: { state, online } })
      expect(wrapper.text()).toContain(line)
    }
  })

  it('SourceIssues lists every issue with its line, and Go to Line', async () => {
    const parsed = parseChart('{key: Q}\n[G]a\n{start_of_tab}\ne|--|')
    const wrapper = mount(SourceIssues, { props: { problems: chartProblems(parsed) } })
    expect(wrapper.text()).toContain(
      format('source.issueLine', { line: 1, message: t('lint.invalidKey') }),
    )
    expect(wrapper.text()).toContain(
      format('source.issueChart', { message: t('lint.unclosedBlock') }),
    )
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('goTo')?.[0]).toEqual(['{key: '.length])
  })

  it('ChordPalette suggests from the key, checks typed chords, and changes nothing until asked', async () => {
    const parsed = parseChart('{key: G}\n[G]Hola [C]mundo')
    const wrapper = mount(ChordPalette, {
      ...withPinia(),
      props: { parsed, target: { kind: 'insert', line: 1 }, instrument: 'guitar' },
    })
    expect(wrapper.text()).toContain(format('palette.basedOnKey', { key: 'G' }))
    // Before a chord is picked, the button says what it will do, with no dangling word.
    expect(wrapper.get('[data-testid="palette-insert"]').text()).toBe(t('action.insertAChord'))
    const em = wrapper
      .findAll('[data-testid="palette-chord"]')
      .find((entry) => entry.text() === 'Em')
    await em?.trigger('click')
    expect(wrapper.emitted('insert')).toBeUndefined()
    await wrapper.get('[data-testid="palette-insert"]').trigger('click')
    expect(wrapper.emitted('insert')?.[0]).toEqual(['Em'])
    await wrapper.get('#palette-entry').setValue('Chorus')
    await wrapper.get('#palette-entry').trigger('blur')
    expect(wrapper.text()).toContain(t('palette.invalid'))

    const replacing = mount(ChordPalette, {
      ...withPinia(),
      props: { parsed, target: { kind: 'chord', inner: 'C', line: 1 }, instrument: 'piano' },
    })
    expect(replacing.get('[data-testid="palette-replace"]').text()).toBe(
      format('action.replaceOnly', { chord: 'C' }),
    )
    await replacing
      .findAll('[data-testid="palette-chord"]')
      .find((entry) => entry.text() === 'D')
      ?.trigger('click')
    expect(replacing.text()).toContain(format('palette.current', { chord: 'C' }))
    await replacing.get('[data-testid="palette-replace"]').trigger('click')
    expect(replacing.emitted('replace')?.[0]).toEqual(['D'])
    await replacing.get('[data-testid="palette-remove"]').trigger('click')
    expect(replacing.emitted('remove')).toHaveLength(1)

    const noKey = mount(ChordPalette, {
      ...withPinia(),
      props: {
        parsed: parseChart('[G]a'),
        target: { kind: 'blocked', line: null },
        instrument: 'guitar',
      },
    })
    expect(noKey.text()).toContain(t('palette.noKey'))
    expect(noKey.text()).toContain(t('palette.placeCursor'))
  })

  it('SectionsPanel moves with buttons, disables the ends, and explains what it can’t change', async () => {
    const source = '{sov: Verse 1}\n[G]a\n{eov}\n{soc}\n[C]b\n{eoc}'
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: source, parsed: parseChart(source), cursorLine: null },
      attachTo: document.body,
    })
    const up = wrapper.get(`[aria-label="${format('action.moveUp', { name: 'Verse 1' })}"]`)
    expect(up.attributes('disabled')).toBeDefined()
    await wrapper
      .get(`[aria-label="${format('action.moveDown', { name: 'Verse 1' })}"]`)
      .trigger('click')
    expect(wrapper.emitted('change')?.[0]?.[0]).toBe(
      '{soc}\n[C]b\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}',
    )

    const shared = '{sov} {tempo: 80}\n[G]a\n{eov}'
    const boundary = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: shared, parsed: parseChart(shared), cursorLine: null },
    })
    expect(boundary.text()).toContain(t('sections.boundary'))
    const broken = '{sov}\n[G]a\n{soc}'
    const malformed = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: broken, parsed: parseChart(broken), cursorLine: null },
    })
    expect(malformed.text()).toContain(t('sections.malformed'))
  })
})
