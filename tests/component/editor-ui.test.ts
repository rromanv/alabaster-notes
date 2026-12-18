// Dexie looks for a global indexedDB when it loads; it must be in place before any app module.
import 'fake-indexeddb/auto'

import { deleteCharBackward } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { mount } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import JSZip from 'jszip'

import ChordPalette from '@/components/editor/ChordPalette.vue'
import SaveStatus from '@/components/editor/SaveStatus.vue'
import SectionsPanel from '@/components/editor/SectionsPanel.vue'
import SourceEditor from '@/components/editor/SourceEditor.vue'
import SourceIssues from '@/components/editor/SourceIssues.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import { format, t } from '@/copy/en'
import * as live from '@/db/library/live'
import * as download from '@/export/download'
import * as operations from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import { libraryTables } from '@/db/records'
import type { Timers } from '@/editor/autosave'
import { EDITOR_TIMERS } from '@/editor/timers'
import { chartProblems } from '@/editor/source/lint'
import { failureKey } from '@/library/messages'
import {
  keep,
  recoveriesOf,
  recoveryFor,
  resetUnsaved,
  snapshotUnresolvedDrafts,
} from '@/editor/unsaved'
import { docText, positionAt } from '@/editor/visual/serialize'
import type { SwitchOutcome } from '@/bootstrap/runner'
import { parseChart } from '@/music'

import { ALICE, BOB, CAROL } from '../support/fake-api'
import {
  chart,
  libraryApp as baseLibraryApp,
  song,
  songId,
  type LibraryApp,
} from './library-harness'

// Scales ChartEditorView's autosave/parse/retry/flush timers by 1/25 while preserving real async
// ordering with Dexie/fake-indexeddb (DEBOUNCE=32ms, parse=6ms, RETRY[0]=80ms, FLUSH_WAIT=200ms).
const TIMER_SCALE = 25
const fastTimers: Timers = {
  set: (run, ms) => setTimeout(run, Math.max(1, Math.ceil(ms / TIMER_SCALE))),
  clear: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}
const waitPast = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(25, Math.ceil(ms / TIMER_SCALE) + 25)))

const libraryApp: typeof baseLibraryApp = (items, path, options) =>
  baseLibraryApp(items, path, {
    ...options,
    provide: { [EDITOR_TIMERS]: fastTimers, ...options?.provide },
  })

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
  // Spies on shared modules (operations, live reads, the account store) never carry over.
  vi.restoreAllMocks()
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

/** Types through the editor's own input handling, so refusals apply as they do for a keyboard. */
function typeKeys(editor: Editor, offset: number, text: string): void {
  const pos = positionAt(editor.state.doc, offset)
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos))),
  )
  for (const char of text) {
    const { view } = editor
    const { from, to } = view.state.selection
    const handled = view.someProp('handleTextInput', (handle) =>
      handle(view, from, to, char, () => view.state.tr.insertText(char, from, to)),
    )
    if (handled !== true) view.dispatch(view.state.tr.insertText(char, from, to))
  }
}

/** The Source editor's CodeMirror view, inside its shadow root. */
function sourceView(): EditorView {
  const root = document.querySelector('[data-testid="source-editor"]')?.shadowRoot
  const content = root?.querySelector<HTMLElement>('.cm-content')
  const view = content === null || content === undefined ? null : EditorView.findFromDOM(content)
  if (view === null) throw new Error('no Source view')
  return view
}

/** Holds the next call of `name` until the returned release runs. */
function holdNext(name: 'saveChart' | 'addArrangementFrom') {
  const real = operations[name] as (...args: unknown[]) => Promise<unknown>
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const spy = vi.spyOn(operations, name).mockImplementationOnce((async (...args: unknown[]) => {
    await gate
    return real(...args)
  }) as never)
  return {
    spy,
    release: () => {
      release()
    },
  }
}

function typeAt(editor: Editor, offset: number, text: string): void {
  const pos = positionAt(editor.state.doc, offset)
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos))),
  )
  const { from, to } = editor.state.selection
  editor.view.dispatch(editor.state.tr.insertText(text, from, to))
}

const SECOND = '60000000-0000-4000-8000-000000000002'
const FIRST_SOURCE = '{title: Corazón Abierto}\n{key: G}\n[G]Te doy mi co[C]razón'
const SECOND_SOURCE = '{title: Corazón Abierto}\n{key: D}\n[D]Acústica'
const TWO = [
  song(1, { title: 'Corazón Abierto', language: 'es' }),
  chart(1, 1, FIRST_SOURCE),
  chart(2, 1, SECOND_SOURCE, 'Acoustic'),
]

/** A Visual editor other than `previous`, once the screen has built it. */
async function newVisualEditor(previous: Editor): Promise<Editor> {
  let found: Editor | undefined
  await vi.waitFor(() => {
    found = document.querySelector<HTMLElement & { editor?: Editor }>('.ce-visual')?.editor
    if (found === undefined || found === previous) throw new Error('same editor')
  })
  if (found === undefined) throw new Error('no editor')
  return found
}

async function openEditorMenu(): Promise<HTMLElement> {
  if (document.querySelector('[data-testid="editor-menu"]') === null) {
    document.querySelector<HTMLButtonElement>('[data-testid="editor-more"]')?.click()
    await nextTick()
  }
  const menu = document.querySelector<HTMLElement>('[data-testid="editor-menu"]')
  if (menu === null) throw new Error('no editor menu')
  return menu
}

async function saveAsNew(): Promise<void> {
  const menu = await openEditorMenu()
  const item = menu.querySelector<HTMLElement>('[data-testid="save-as-arrangement"]')
  if (item === null) throw new Error('no save-as-arrangement item')
  item.click()
  await nextTick()
}

function buttonNamed(name: string, within: ParentNode = document): HTMLButtonElement {
  const found = [...within.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent.trim() === name,
  )
  if (found === undefined) throw new Error(`no ${name} button`)
  return found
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

/** Another window deletes the open arrangement; waits for the conflict, returns its text. */
async function deleteElsewhere(): Promise<string> {
  const row = await tables().arrangements.get(ARRANGEMENT)
  if (row === undefined) throw new Error('no chart')
  await tables().arrangements.put({ ...row, localRev: localRevOf(row) + 1, deletedAt: Date.now() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
  })
  return row.source
}

/** Mounts the switch dialog over the app and waits until it can be confirmed. */
async function openSwitchDialog() {
  const pinia = getActivePinia()
  if (pinia === undefined) throw new Error('no pinia')
  const dialog = mount(SwitchAccountDialog, {
    props: { open: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
  await vi.waitFor(
    () => {
      expect(document.querySelector('[data-testid="switch-confirm"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="switch-checking"]')).toBeNull()
    },
    { timeout: 8000 },
  )
  return dialog
}

describe('the chart editor', () => {
  it.each(['name', 'pending'])(
    'keeps recovery separate from the sibling %s during a copy (I8-1/2)',
    async (scenario) => {
      app = await libraryApp(
        [
          song(1, { title: 'Inventory' }),
          chart(1, 1, ''),
          chart(2, 1, 'Sibling contents', 'Sibling label'),
        ],
        '/library',
        { shell: true },
      )
      const owner = app.enrolled.session
      const { arrangements, outbox } = tables()
      await arrangements.update(ARRANGEMENT, { deletedAt: 20 })
      keep({
        owner,
        songId: songId(1),
        arrangementId: ARRANGEMENT,
        title: 'Inventory',
        baseRev: 1,
        baseText: '',
        text: 'Recovered inventory',
      })
      await app.router.push(`/songs/${songId(1)}/chart?arrangement=${SECOND}`)
      const restore = () =>
        document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')
      await vi.waitFor(() => {
        expect(restore()).not.toBeNull()
      })
      if (scenario === 'pending') {
        const copy = holdNext('addArrangementFrom')
        try {
          await saveAsNew()
          await vi.waitFor(() => {
            expect(copy.spy).toHaveBeenCalledOnce()
          })
          expect(restore()?.disabled).toBe(true)
          restore()?.click()
          expect(recoveriesOf(owner, songId(1))).toHaveLength(1)
        } finally {
          copy.release()
        }
        await vi.waitFor(async () => {
          expect(await arrangements.count()).toBe(3)
        })
        await waitPast(1200)
        expect(JSON.stringify(await outbox.toArray())).not.toContain('Recovered inventory')
        return
      }
      await outbox.add({
        ...owner,
        userId: BOB.id,
        opId: crypto.randomUUID(),
        entityId: SECOND,
        entityType: 'arrangement',
        status: 'pending',
        mutation: { op: 'delete' },
        baseRevision: 1,
        attempts: 0,
        createdAt: 2,
      })
      restore()?.click()
      await app.settle()
      const undo = document.querySelector<HTMLButtonElement>('[data-testid="editor-undo"]')
      expect(undo?.disabled).toBe(true)
      const banner = document.querySelector('[data-testid="editor-conflict"]')
      if (!banner) throw new Error('Recovery not retained')
      buttonNamed(t('action.saveAsArrangement'), banner).click()
      await vi.waitFor(async () => {
        expect(await arrangements.count()).toBe(3)
      })
      const copies = JSON.stringify(await outbox.toArray())
      expect(copies).toContain('Recovered inventory')
      expect(copies).not.toContain('Sibling label')
      expect(copies).not.toContain('Sibling contents')
    },
  )

  it('keeps a disputed recovery bound to its original source, not the open sibling', async () => {
    app = await libraryApp(
      [song(1, { title: 'Local item' }), chart(1, 1, ''), chart(2, 1, '')],
      '/library',
      { shell: true },
    )
    const owner = app.enrolled.session
    const { arrangements, outbox } = tables()
    await arrangements.update(ARRANGEMENT, { deletedAt: 20 })
    const seq = await outbox.add({
      ...owner,
      userId: BOB.id,
      entityType: 'arrangement',
      entityId: ARRANGEMENT,
      opId: crypto.randomUUID(),
      baseRevision: 1,
      mutation: { op: 'delete' },
      createdAt: 20,
      status: 'pending',
      attempts: 0,
    })
    const before = await outbox.toArray()
    keep({
      owner,
      songId: songId(1),
      arrangementId: ARRANGEMENT,
      title: 'Local item',
      baseRev: 1,
      baseText: '',
      arrangementName: 'Original label',
      text: '{title: Recovery marker}',
    })
    await app.router.push(`/songs/${songId(1)}/chart?arrangement=${SECOND}`)
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="restore-recovery"]')).not.toBeNull()
    })
    document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')?.click()
    await app.settle()
    const banner = document.querySelector('[data-testid="editor-conflict"]')
    if (!banner) throw new Error('Expected a pending recovery')
    const draft = snapshotUnresolvedDrafts(owner)[0]
    expect(draft).toMatchObject({
      arrangementId: ARRANGEMENT,
      arrangementName: 'Original label',
      songTitle: 'Local item',
      baseRev: 1,
      baseText: '',
    })
    expect(draft?.text).toContain('Recovery marker')
    const downloadCopy = vi.spyOn(download, 'saveFile').mockImplementation(() => undefined)
    buttonNamed(t('action.exportCopy'), banner).click()
    await app.settle()
    expect(downloadCopy).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('export.failed'))
    app.account.mismatch = { userId: BOB.id, email: BOB.email }
    const dialog = await openSwitchDialog()
    try {
      const switchDialog = document.querySelector('[data-testid="switch-dialog"]')
      if (!switchDialog) throw new Error('Missing account switch dialog')
      buttonNamed(t('action.exportCopy'), switchDialog).click()
      await vi.waitFor(() => {
        expect(switchDialog.textContent).toContain(t('export.failed'))
      })
      expect(downloadCopy).not.toHaveBeenCalled()
      expect(await outbox.toArray()).toEqual(before)
    } finally {
      dialog.unmount()
      app.account.mismatch = null
      await app.settle()
    }
    const save = vi.spyOn(operations, 'addArrangementFrom')
    buttonNamed(t('action.saveAsArrangement'), banner).click()
    await vi.waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1)
    })
    expect((await save.mock.results[0]?.value)?.kind).not.toBe('ok')
    expect(draft?.arrangementId).toBe(ARRANGEMENT)
    const deps = app.library.writeDeps()
    if (!deps) throw new Error('No owner')
    const snapshot = await live.readFullBackupSnapshot(deps.access, owner)
    expect(snapshot.excludesDraft?.(songId(1), draft?.arrangementId ?? null)).toBe(true)
    expect(await outbox.toArray()).toEqual(before)
    expect((await arrangements.get(SECOND))?.source).toBe('')
    await outbox.update(seq, { userId: owner.userId })
    await app.settle()
    buttonNamed(t('action.exportCopy'), banner).click()
    await vi.waitFor(() => {
      expect(downloadCopy).toHaveBeenCalledOnce()
    })
    buttonNamed(t('action.saveAsArrangement'), banner).click()
    await vi.waitFor(async () => {
      expect(await arrangements.count()).toBe(3)
    })
    expect((await arrangements.get(SECOND))?.source).toBe('')
  })

  it.each(['arrangement', 'song'])(
    'scopes the real switch ZIP to verified work with a disputed %s',
    async (type) => {
      app = await libraryApp([
        song(1, { title: 'Restricted item' }),
        chart(1, 1, '{title: Restricted marker}', 'Restricted name'),
        song(2, { title: 'Verified item' }),
        chart(2, 2, '{title: Verified marker}', 'Verified name'),
      ])
      const owner = app.enrolled.session
      const { outbox } = tables()
      const row = {
        ...owner,
        opId: crypto.randomUUID(),
        entityType: 'arrangement',
        entityId: SECOND,
        mutation: { op: 'put', body: { name: 'Verified name', source: '', songId: songId(2) } },
        baseRevision: 1,
        status: 'pending' as const,
        attempts: 0,
        createdAt: 1,
      }
      await outbox.bulkAdd([
        row,
        {
          ...row,
          userId: BOB.id,
          opId: crypto.randomUUID(),
          entityType: type,
          entityId: type === 'song' ? songId(1) : ARRANGEMENT,
        },
      ])
      await app.settle()
      expect(app.account.outbox).toBe(1)
      app.account.mismatch = { userId: BOB.id, email: BOB.email }
      const dialog = await openSwitchDialog()
      const capture = vi.spyOn(download, 'zipFile')
      try {
        buttonNamed(t('export.songsFirst')).click()
        await vi.waitFor(() => {
          expect(capture).toHaveBeenCalledTimes(1)
        })
        const file = await capture.mock.results[0]?.value
        if (!file) throw new Error('Expected switch archive')
        const archive = await JSZip.loadAsync(await file.blob.arrayBuffer())
        const entries = await Promise.all(
          Object.values(archive.files).map(async (item) => [item.name, await item.async('string')]),
        )
        const serialized = JSON.stringify(entries)
        expect(serialized).toContain('Verified marker')
        expect(serialized).toContain('Verified name')
        expect(serialized).not.toContain('Restricted')
        expect(serialized).not.toContain(BOB.id)
        expect(await outbox.count()).toBe(2)
      } finally {
        dialog.unmount()
      }
    },
  )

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

describe('the chart editor, round 1 regressions', () => {
  it('builds a new editor for each arrangement, and saves each to itself (Sol R1)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`)
    const first = await visualEditor()
    await app.router.replace({ query: { arrangement: SECOND } })
    await app.settle()
    const second = await newVisualEditor(first)
    expect(docText(second.state.doc)).toBe(SECOND_SOURCE)
    typeAt(second, '{title: Corazón Abierto}\n{key: D}\n[D]'.length, 'B ')
    await saved()
    expect((await tables().arrangements.get(SECOND))?.source).toBe(
      '{title: Corazón Abierto}\n{key: D}\n[D]B Acústica',
    )
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(FIRST_SOURCE)
  })

  it('carries on saving when a save meets only a rename made elsewhere (Opus R1)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'mine ')
    const current = await tables().arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('missing')
    // The rename lands first, then this window's save, before the live read arrives.
    void tables().arrangements.put({
      ...current,
      name: 'Renamed',
      localRev: localRevOf(current) + 1,
    })
    editor.commands.keyboardShortcut('Mod-s')
    await saved()
    const stored = await tables().arrangements.get(ARRANGEMENT)
    expect(stored?.source).toBe('{title: Corazón Abierto}\n{key: G}\n[G]mine Te doy mi co[C]razón')
    expect(stored?.name).toBe('Renamed')
    expect(document.querySelector('[data-testid="editor-conflict"]')).toBeNull()
    typeAt(editor, LYRIC, 'more ')
    await vi.waitFor(
      async () => {
        const again = await tables().arrangements.get(ARRANGEMENT)
        if (again?.source.includes('more mine') !== true) throw new Error('not saved yet')
      },
      { timeout: 4000 },
    )
  })

  it('Save as New Arrangement holds the original while the copy is written (Sol R1, R2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    const copy = holdNext('addArrangementFrom')
    try {
      typeAt(editor, LYRIC, 'copy ')
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalled()
      })
      // A second press while the copy is written makes no second copy (Neon R2).
      const busyMenu = await openEditorMenu()
      expect(
        busyMenu
          .querySelector<HTMLElement>('[data-testid="save-as-arrangement"]')
          ?.hasAttribute('data-disabled'),
      ).toBe(true)
      typeAt(editor, LYRIC, 'latest ')
      await waitPast(1200)
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(FIRST_SOURCE)
      copy.release()
      await vi.waitFor(
        async () => {
          const all = await tables().arrangements.where('songId').equals(songId(1)).toArray()
          expect(all).toHaveLength(2)
          expect(all.find((entry) => entry.id !== ARRANGEMENT)?.source).toContain(
            'latest copy Te doy',
          )
        },
        { timeout: 4000 },
      )
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(FIRST_SOURCE)
      // Once the copy is done, Save as New can be pressed again (Opus R6).
      await vi.waitFor(async () => {
        const doneMenu = await openEditorMenu()
        expect(
          doneMenu
            .querySelector<HTMLElement>('[data-testid="save-as-arrangement"]')
            ?.hasAttribute('data-disabled'),
        ).toBe(false)
      })
    } finally {
      copy.release()
    }
  })

  it('a copy that fails from the conflict banner leaves the original paused', async () => {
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
    await vi.waitFor(() => {
      if (document.querySelector('[data-testid="editor-conflict"]') === null)
        throw new Error('no banner')
    })
    vi.spyOn(operations, 'addArrangementFrom').mockResolvedValueOnce({ kind: 'failed' })
    const saving = vi.spyOn(operations, 'saveChart')
    const banner = document.querySelector('[data-testid="editor-conflict"]')
    if (banner === null) throw new Error('no banner')
    buttonNamed(t('action.saveAsArrangement'), banner).click()
    await app.settle()
    typeAt(editor, LYRIC, 'more ')
    await waitPast(1200)
    // Still paused for the musician's choice: not even an attempt to write the original.
    expect(saving).not.toHaveBeenCalled()
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe('theirs')
    expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
  })

  it('Keep Editing leaves the arrangement picker on the open chart (Opus R1)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`)
    const editor = await visualEditor()
    tables().arrangements.hook('updating', () => {
      throw new Error('not now')
    })
    typeAt(editor, LYRIC, 'unsaved ')
    const select = document.querySelector<HTMLSelectElement>('[data-testid="editor-arrangement"]')
    if (select === null) throw new Error('no select')
    select.value = SECOND
    select.dispatchEvent(new Event('change'))
    await vi.waitFor(
      () => {
        if (document.querySelector('[data-testid="confirm-dialog"]') === null)
          throw new Error('no dialog')
      },
      { timeout: 8000 },
    )
    buttonNamed(t('action.keepEditing')).click()
    await app.settle()
    expect(
      document.querySelector<HTMLSelectElement>('[data-testid="editor-arrangement"]')?.value,
    ).toBe(ARRANGEMENT)
    expect(app.router.currentRoute.value.query.arrangement).toBe(ARRANGEMENT)
  }, 15_000)

  it('restores kept text after switching back, without touching a newer save (§18 AM1)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    const alice = tables()
    const refuse = () => {
      throw new Error('not now')
    }
    alice.arrangements.hook('updating', refuse)
    typeAt(editor, LYRIC, 'kept ')
    await app.switchTo(BOB)
    // Another window, as Alice, saves revision N+1 meanwhile.
    alice.arrangements.hook('updating').unsubscribe(refuse)
    const current = await alice.arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('missing')
    await alice.arrangements.put({
      ...current,
      source: 'theirs',
      localRev: localRevOf(current) + 1,
    })
    await app.switchBack()
    await vi.waitFor(() => {
      if (document.querySelector('[data-testid="editor-recovery"]') === null)
        throw new Error('no offer')
    })
    document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')?.click()
    await app.settle()
    const restored = await visualEditor()
    expect(docText(restored.state.doc)).toBe(
      '{title: Corazón Abierto}\n{key: G}\n[G]kept Te doy mi co[C]razón',
    )
    expect(document.querySelector('[data-testid="editor-conflict"]')?.textContent).toContain(
      t('editor.changedElsewhere'),
    )
    await waitPast(1200)
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe('theirs')
  }, 15_000)

  it('opens the switch dialog from the editor and holds every edit while it switches (§18 AM2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'saved ')
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    await app.settle()
    const notice = document.querySelector('[data-testid="editor-account-notice"]')
    if (notice === null) throw new Error('no notice')
    buttonNamed(format('account.switchAction', { current: BOB.email }), notice).click()
    await vi.waitFor(
      () => {
        const confirm = document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')
        if (confirm === null || confirm.disabled) throw new Error('still checking')
      },
      { timeout: 8000 },
    )
    // The dialog saved the chart before it showed the warning.
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(
      '{title: Corazón Abierto}\n{key: G}\n[G]saved Te doy mi co[C]razón',
    )
    let finish: (outcome: SwitchOutcome) => void = () => undefined
    const switching = vi.spyOn(app.account, 'switchAccount').mockReturnValue(
      new Promise<SwitchOutcome>((resolve) => {
        finish = resolve
      }),
    )
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await app.settle()
    expect(switching).toHaveBeenCalled()
    // Read-only while the switch runs: the editor, its keys and the toolbar take nothing.
    expect(editor.isEditable).toBe(false)
    expect(editor.view.dom.getAttribute('contenteditable')).toBe('false')
    editor.commands.keyboardShortcut('Mod-z')
    await app.settle()
    expect(docText(editor.state.doc)).toBe(
      '{title: Corazón Abierto}\n{key: G}\n[G]saved Te doy mi co[C]razón',
    )
    expect(document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.disabled).toBe(
      true,
    )
    finish('not-switched')
    await app.settle()
    expect(editor.isEditable).toBe(true)
  }, 20_000)
})

describe('the chart editor, round 2 regressions', () => {
  it('waits for a write still out before leaving, even when the text matches the old one (Sol R1)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    const write = holdNext('saveChart')
    try {
      typeAt(editor, LYRIC, 'x')
      await vi.waitFor(() => {
        expect(write.spy).toHaveBeenCalled()
      })
      // Undone while the write is out: the screen shows the stored text again.
      editor.commands.keyboardShortcut('Mod-z')
      expect(docText(editor.state.doc)).toBe(FIRST_SOURCE)
      void app.router.push('/settings')
      await app.settle()
      expect(app.router.currentRoute.value.path).toBe(`/songs/${songId(1)}/chart`)
      write.release()
      await vi.waitFor(
        () => {
          expect(app?.router.currentRoute.value.path).toBe('/settings')
        },
        { timeout: 4000 },
      )
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(FIRST_SOURCE)
    } finally {
      write.release()
    }
  })

  it('a first save during Done lands on the new chart and Done still leaves (Sol R1)', async () => {
    app = await libraryApp([song(3)], `/songs/${songId(3)}/chart`, { shell: true })
    const editor = await visualEditor()
    typeAt(editor, '{title: Song 3}\n'.length, 'Hola')
    document.querySelector<HTMLAnchorElement>('[data-testid="editor-done"]')?.click()
    await vi.waitFor(
      () => {
        expect(app?.router.currentRoute.value.name).toBe('song')
      },
      { timeout: 4000 },
    )
    const stored = await tables().arrangements.where('songId').equals(songId(3)).first()
    expect(stored?.source).toBe('{title: Song 3}\nHola')
  })

  it('leaving right after a rename elsewhere saves, without asking to discard (Sol R2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'mine ')
    const current = await tables().arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('missing')
    const deps = app.library.writeDepsFor(app.library.session)
    if (deps === null) throw new Error('no write session')
    const renaming = operations.renameArrangement(deps, ARRANGEMENT, localRevOf(current), 'Renamed')
    void app.router.push('/settings')
    expect((await renaming).kind).toBe('ok')
    await vi.waitFor(
      () => {
        expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull()
        expect(app?.router.currentRoute.value.path).toBe('/settings')
      },
      { timeout: 4000 },
    )
    const stored = await tables().arrangements.get(ARRANGEMENT)
    expect(stored?.name).toBe('Renamed')
    expect(stored?.source).toBe('{title: Corazón Abierto}\n{key: G}\n[G]mine Te doy mi co[C]razón')
  })

  it('the palette never acts on the last arrangement’s chord after a switch (Sol R2)', async () => {
    const longer = `${SECOND_SOURCE} with more ordinary lyrics to remove`
    app = await libraryApp(
      [
        song(1, { title: 'Corazón Abierto', language: 'es' }),
        chart(1, 1, FIRST_SOURCE),
        chart(2, 1, longer, 'Acoustic'),
      ],
      `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`,
      { shell: true },
    )
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    let first: EditorView | undefined
    await vi.waitFor(() => {
      first = sourceView()
    })
    if (first === undefined) throw new Error('no Source view')
    first.dispatch({ selection: { anchor: FIRST_SOURCE.indexOf('[C]') + 1 } })
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    expect(
      document.querySelector<HTMLButtonElement>('[data-testid="palette-remove"]')?.disabled,
    ).toBe(false)
    await app.router.replace({ query: { arrangement: SECOND } })
    await app.settle()
    const second = sourceView()
    expect(second).not.toBe(first)
    document.querySelector<HTMLButtonElement>('[data-testid="palette-remove"]')?.click()
    await waitPast(1200)
    expect(second.state.sliceDoc()).toBe(longer)
    expect((await tables().arrangements.get(SECOND))?.source).toBe(longer)
  })

  it('offers kept text for a deleted arrangement when the song’s chart is opened normally (Sol R2)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const alice = tables()
    const refuse = () => {
      throw new Error('not now')
    }
    alice.arrangements.hook('updating', refuse)
    typeAt(editor, LYRIC, 'keep my words ')
    await app.switchTo(BOB)
    alice.arrangements.hook('updating').unsubscribe(refuse)
    const current = await alice.arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('missing')
    await alice.arrangements.put({
      ...current,
      deletedAt: Date.now(),
      localRev: localRevOf(current) + 1,
    })
    await app.switchBack()
    await app.router.push(`/songs/${songId(1)}`)
    await app.settle()
    document.querySelector<HTMLAnchorElement>('[data-testid="edit-chart"]')?.click()
    await visualEditor()
    expect(app.router.currentRoute.value.query.arrangement).toBe(SECOND)
    await vi.waitFor(() => {
      if (document.querySelector('[data-testid="editor-recovery"]') === null)
        throw new Error('no offer')
    })
    document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')?.click()
    await app.settle()
    expect(document.querySelector('[data-testid="editor-conflict"]')?.textContent).toContain(
      t('form.chartDeletedElsewhere'),
    )
    await waitPast(1200)
    // Nothing reaches the chart that's open; Save as New Arrangement keeps the text.
    expect((await tables().arrangements.get(SECOND))?.source).toBe(SECOND_SOURCE)
  }, 15_000)

  it('a chart opened while a confirmed switch runs is read-only too (Sol R2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const first = await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    await app.settle()
    const notice = document.querySelector('[data-testid="editor-account-notice"]')
    if (notice === null) throw new Error('no notice')
    buttonNamed(format('account.switchAction', { current: BOB.email }), notice).click()
    await vi.waitFor(() => {
      expect(
        document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.disabled,
      ).toBe(false)
    })
    let finish: (outcome: SwitchOutcome) => void = () => undefined
    vi.spyOn(app.account, 'switchAccount').mockReturnValue(
      new Promise<SwitchOutcome>((resolve) => {
        finish = resolve
      }),
    )
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await app.settle()
    expect(first.isEditable).toBe(false)
    try {
      await app.router.push(`/songs/${songId(3)}`)
      await app.settle()
      document.querySelector<HTMLAnchorElement>('[data-testid="edit-chart"]')?.click()
      const second = await newVisualEditor(first)
      expect(second.isEditable).toBe(false)
      finish('not-switched')
      await app.settle()
      expect(second.isEditable).toBe(true)
    } finally {
      finish('not-switched')
      await app.settle()
    }
  })

  it('confirming the switch lets go of unsaved text: nothing reaches the next songbook (§13.2, AM2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    tables().arrangements.hook('updating', () => {
      throw new Error('not now')
    })
    typeAt(editor, LYRIC, 'warned ')
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    await app.settle()
    const notice = document.querySelector('[data-testid="editor-account-notice"]')
    if (notice === null) throw new Error('no notice')
    buttonNamed(format('account.switchAction', { current: BOB.email }), notice).click()
    await vi.waitFor(
      () => {
        const dialog = document.querySelector('[data-testid="switch-dialog"]')
        expect(dialog?.textContent).toContain(
          format('switch.unsavedChart', { title: 'Corazón Abierto' }),
        )
      },
      { timeout: 8000 },
    )
    const seen: { incoming: ReturnType<typeof libraryTables> | null } = { incoming: null }
    vi.spyOn(app.account, 'switchAccount').mockImplementation(async () => {
      const bob = await app?.switchTo(BOB)
      if (bob === undefined) throw new Error('no app')
      const db = (await bob.connection()).handle.db
      if (db === null) throw new Error('closed')
      seen.incoming = libraryTables(db)
      return 'switched'
    })
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await vi.waitFor(() => {
      expect(seen.incoming).not.toBeNull()
    })
    await app.settle()
    const next = seen.incoming
    if (next === null) throw new Error('no incoming')
    expect(await next.arrangements.count()).toBe(0)
    expect(await next.outbox.count()).toBe(0)
    expect(
      recoveryFor({ userId: ALICE.id, libraryId: ALICE.library }, songId(1), ARRANGEMENT),
    ).toBeUndefined()
    expect(
      recoveryFor({ userId: BOB.id, libraryId: BOB.library }, songId(1), ARRANGEMENT),
    ).toBeUndefined()
  }, 20_000)

  it('the switch dialog checks open charts afresh each time, and when the count can’t be read', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    const refuse = () => {
      throw new Error('not now')
    }
    tables().arrangements.hook('updating', refuse)
    typeAt(editor, LYRIC, 'stuck ')
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    // The fresh count can't be read: the count is unknown, never the one from before the save.
    vi.spyOn(live, 'readConsent').mockRejectedValueOnce(new Error('read failed'))
    const pinia = getActivePinia()
    if (pinia === undefined) throw new Error('no pinia')
    const dialog = mount(SwitchAccountDialog, {
      props: { open: true },
      global: { plugins: [pinia] },
      attachTo: document.body,
    })
    const named = format('switch.unsavedChart', { title: 'Corazón Abierto' })
    await vi.waitFor(
      () => {
        const shown = document.querySelector('[data-testid="switch-dialog"]')
        expect(shown?.textContent).toContain(named)
        expect(shown?.textContent).toContain(
          format('account.switch.unsyncedUnknown', { owner: ALICE.email }),
        )
      },
      { timeout: 8000 },
    )
    expect(document.querySelector('[data-testid="switch-confirm"]')).toBeNull()
    // Try Again saves and names the open charts again once the songbook can be read.
    tables().arrangements.hook('updating').unsubscribe(refuse)
    buttonNamed(t('action.tryAgain')).click()
    await vi.waitFor(
      () => {
        const shown = document.querySelector('[data-testid="switch-dialog"]')
        expect(shown?.textContent).not.toContain(named)
        expect(document.querySelector('[data-testid="switch-confirm"]')).not.toBeNull()
      },
      { timeout: 8000 },
    )
    // Opened again with no chart left open: nothing from the earlier check is shown.
    tables().arrangements.hook('updating', refuse)
    typeAt(editor, LYRIC, 'again ')
    await dialog.setProps({ open: false })
    await dialog.setProps({ open: true })
    await vi.waitFor(
      () => {
        expect(document.querySelector('[data-testid="switch-dialog"]')?.textContent).toContain(
          named,
        )
      },
      { timeout: 8000 },
    )
    await dialog.setProps({ open: false })
    tables().arrangements.hook('updating').unsubscribe(refuse)
    resetUnsaved()
    await dialog.setProps({ open: true })
    await app.settle()
    expect(document.querySelector('[data-testid="switch-dialog"]')?.textContent).not.toContain(
      named,
    )
    dialog.unmount()
  }, 30_000)

  it('a refusal hint goes away with the next change that goes in (Neon R1)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    typeKeys(editor, LYRIC, '{')
    await nextTick()
    expect(document.body.textContent).toContain(t('editor.hint.syntax'))
    typeKeys(editor, LYRIC, 'a')
    await nextTick()
    expect(document.body.textContent).not.toContain(t('editor.hint.syntax'))
  })

  it('Source shows the cursor line’s issue and whole-chart issues above the editor (§4.3)', async () => {
    const source = '{title: Luz}\n{key: Q}\n[G]Hola\n{start_of_tab}\ne|--|'
    app = await libraryApp(
      [song(1, { title: 'Luz' }), chart(1, 1, source)],
      `/songs/${songId(1)}/chart`,
    )
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    let view: EditorView | undefined
    await vi.waitFor(() => {
      view = sourceView()
    })
    if (view === undefined) throw new Error('no Source view')
    expect(document.querySelector('[data-testid="source-chart-issue"]')?.textContent).toContain(
      t('lint.unclosedBlock'),
    )
    view.dispatch({ selection: { anchor: '{title: Luz}\n{key'.length } })
    await nextTick()
    expect(document.querySelector('[data-testid="source-line-issue"]')?.textContent).toContain(
      t('lint.invalidKey'),
    )
    view.dispatch({ selection: { anchor: '{title: Luz}\n{key: Q}\n[G]Ho'.length } })
    await nextTick()
    expect(document.querySelector('[data-testid="source-line-issue"]')?.textContent.trim()).toBe('')
  })

  it('a song deleted elsewhere keeps its title on screen and in the tab (Neon R1, R2)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'mine ')
    const current = await tables().songs.get(songId(1))
    if (current === undefined) throw new Error('missing')
    await tables().songs.put({ ...current, deletedAt: Date.now() })
    await vi.waitFor(() => {
      if (document.querySelector('[data-testid="editor-conflict"]') === null)
        throw new Error('no banner')
    })
    expect(document.querySelector('#editor-heading')?.textContent).toContain('Corazón Abierto')
    expect(document.title).toContain('Corazón Abierto')
  })
})

describe('the chart editor, round 3 regressions', () => {
  it('two quick Save as New presses make one copy (Sol R3)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    await visualEditor()
    const copy = holdNext('addArrangementFrom')
    try {
      const menu = await openEditorMenu()
      const item = menu.querySelector<HTMLElement>('[data-testid="save-as-arrangement"]')
      if (item === null) throw new Error('no copy item')
      item.click()
      item.click()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalled()
      })
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(2)
      })
      await app.settle()
      expect(copy.spy).toHaveBeenCalledOnce()
    } finally {
      copy.release()
    }
  })

  it('Load Latest waits while a copy is written, so both versions are kept (Sol R3)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'my draft ')
    const mine = docText(editor.state.doc)
    const current = await tables().arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('no chart')
    const theirs = 'The other window’s chart'
    await tables().arrangements.put({
      ...current,
      source: theirs,
      localRev: localRevOf(current) + 1,
    })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    })
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      const loadLatest = document.querySelector<HTMLButtonElement>('[data-testid="load-latest"]')
      expect(loadLatest?.disabled).toBe(true)
      loadLatest?.click()
      await nextTick()
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull()
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(2)
      })
      await app.settle()
      const rows = await tables().arrangements.toArray()
      expect(rows.map((row) => row.source).sort()).toEqual([mine, theirs].sort())
      expect(docText(editor.state.doc)).toBe(mine)
    } finally {
      copy.release()
    }
  })

  it('a copy that finishes after a switch of arrangement doesn’t steer the new editor (Sol R3)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const first = await visualEditor()
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      await app.router.replace({ query: { arrangement: SECOND } })
      const second = await newVisualEditor(first)
      expect(docText(second.state.doc)).toBe(SECOND_SOURCE)
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(3)
      })
      await app.settle()
      expect(app.router.currentRoute.value.query.arrangement).toBe(SECOND)
      expect(docText(second.state.doc)).toBe(SECOND_SOURCE)
    } finally {
      copy.release()
    }
  })

  it('a chart opened in the incoming songbook during the switch is writable once it’s done (Sol R3)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const first = await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    await app.settle()
    const notice = document.querySelector('[data-testid="editor-account-notice"]')
    if (notice === null) throw new Error('no notice')
    buttonNamed(format('account.switchAction', { current: BOB.email }), notice).click()
    await vi.waitFor(() => {
      expect(
        document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.disabled,
      ).toBe(false)
    })
    let finish: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const instance = app
    vi.spyOn(app.account, 'switchAccount').mockImplementation(async () => {
      await instance.switchTo(BOB, [song(3, { title: 'Bob’s Song' })])
      await gate
      return 'switched'
    })
    try {
      document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
      await vi.waitFor(() => {
        expect(app?.account.profile?.userId).toBe(BOB.id)
      })
      await app.router.push(`/songs/${songId(3)}/chart`)
      const incoming = await newVisualEditor(first)
      expect(incoming.isEditable).toBe(false)
      finish()
      await app.settle()
      expect(incoming.isEditable).toBe(true)
    } finally {
      finish()
      await app.settle()
    }
  })

  it('Source says why it refused to join two line breaks (Opus, Neon R3)', async () => {
    const source = '{title: Luz}\ntop\nabc\rD\ndef'
    app = await libraryApp(
      [song(1, { title: 'Luz' }), chart(1, 1, source)],
      `/songs/${songId(1)}/chart`,
    )
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    let view: EditorView | undefined
    await vi.waitFor(() => {
      view = sourceView()
    })
    if (view === undefined) throw new Error('no Source view')
    view.dispatch({ selection: { anchor: '{title: Luz}\ntop\nabc\rD'.length } })
    deleteCharBackward(view)
    await nextTick()
    expect(view.state.sliceDoc()).toBe(source)
    expect(document.body.textContent).toContain(t('editor.hint.sourceLineEnding'))
  })

  it('Sections says why it refused to join two line breaks (Sol R3)', async () => {
    const source = 'Intro\r{start_of_verse}\nVerse\n{end_of_verse}\n\nChorus'
    const wrapper = mount(SectionsPanel, {
      global: { plugins: [createPinia()] },
      props: { text: source, parsed: parseChart(source), cursorLine: null },
      attachTo: document.body,
    })
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: t('section.verse') })}"]`)
      .trigger('click')
    await nextTick()
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')
    if (dialog === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), dialog).click()
    await nextTick()
    expect(wrapper.emitted('change')).toBeUndefined()
    expect(wrapper.text()).toContain(t('sections.lineEnding'))
    wrapper.unmount()
  })

  it('a mode change leaves the palette waiting for the new editor’s cursor (Opus R3)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`)
    const editor = await visualEditor()
    const chordAt = positionAt(editor.state.doc, FIRST_SOURCE.indexOf('[C]'))
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, chordAt)),
    )
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const remove = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="palette-remove"]')?.disabled
    expect(remove()).toBe(false)
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    await vi.waitFor(() => {
      sourceView()
    })
    document.querySelector<HTMLButtonElement>('[data-testid="mode-visual"]')?.click()
    await newVisualEditor(editor)
    await nextTick()
    expect(remove()).not.toBe(false)
  })
})

describe('the chart editor, round 4 regressions', () => {
  it('a live update while a copy is written waits as a conflict; the copy keeps its text (Sol, Opus R4)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const original = docText(editor.state.doc)
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      const row = await tables().arrangements.get(ARRANGEMENT)
      if (row === undefined) throw new Error('no chart')
      const theirs = 'A newer version in the other window'
      await tables().arrangements.put({ ...row, source: theirs, localRev: localRevOf(row) + 1 })
      await app.settle()
      // Not taken over: the screen still shows what's being copied.
      expect(docText(editor.state.doc)).toBe(original)
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(3)
      })
      const copied = (await tables().arrangements.toArray()).find(
        (item) => ![ARRANGEMENT, SECOND].includes(item.id),
      )
      if (copied === undefined) throw new Error('no copy')
      await vi.waitFor(() => {
        expect(app?.router.currentRoute.value.query.arrangement).toBe(copied.id)
      })
      await saved()
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(theirs)
      expect((await tables().arrangements.get(copied.id))?.source).toBe(original)
      expect(docText(editor.state.doc)).toBe(original)
      expect(document.querySelector('[data-testid="editor-conflict"]')).toBeNull()
    } finally {
      copy.release()
    }
  })

  it('typing while a copy is written says Unsaved, not Saved (Sol R4)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'Already saved ')
    await saved()
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      typeAt(editor, LYRIC, 'Not yet saved ')
      await nextTick()
      expect(
        document.querySelector('[data-testid="save-status"]')?.getAttribute('data-state'),
      ).toBe('unsaved')
    } finally {
      copy.release()
      await app.settle()
    }
  })

  it('a copy finishing while the leave dialog is open retires it, and goes where the musician chose (Sol R4, R6)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'My take ')
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      const picker = document.querySelector<HTMLSelectElement>('[data-testid="editor-arrangement"]')
      if (picker === null) throw new Error('no arrangement picker')
      picker.value = SECOND
      picker.dispatchEvent(new Event('change'))
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(t('confirm.leave.title'))
      })
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(3)
      })
      // Everything on screen is stored now: no warning that says otherwise.
      await vi.waitFor(() => {
        expect(app?.router.currentRoute.value.query.arrangement).toBe(SECOND)
      })
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull()
    } finally {
      copy.release()
    }
  })

  it('staying while the copy is written names the copy in the address once it’s done (Sol R4)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'My take ')
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      const picker = document.querySelector<HTMLSelectElement>('[data-testid="editor-arrangement"]')
      if (picker === null) throw new Error('no arrangement picker')
      picker.value = SECOND
      picker.dispatchEvent(new Event('change'))
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(t('confirm.leave.title'))
      })
      buttonNamed(t('action.keepEditing')).click()
      await app.settle()
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(3)
      })
      await app.settle()
      const copied = (await tables().arrangements.toArray()).find(
        (item) => ![ARRANGEMENT, SECOND].includes(item.id),
      )
      expect(app.router.currentRoute.value.query.arrangement).toBe(copied?.id)
    } finally {
      copy.release()
    }
  })

  it('staying when typing after the copy is still unsaved names the copy in the address (Sol R4, R6)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'My take ')
    const copy = holdNext('addArrangementFrom')
    const refuse = () => {
      throw new Error('not now')
    }
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      tables().arrangements.hook('updating', refuse)
      typeAt(editor, LYRIC, 'more ')
      const picker = document.querySelector<HTMLSelectElement>('[data-testid="editor-arrangement"]')
      if (picker === null) throw new Error('no arrangement picker')
      picker.value = SECOND
      picker.dispatchEvent(new Event('change'))
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(t('confirm.leave.title'))
      })
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(3)
      })
      await app.settle()
      // The later typing isn't stored yet: the warning stays, and staying is still a choice.
      expect(document.querySelector('[data-testid="confirm-dialog"]')?.textContent).toContain(
        t('confirm.leave.body'),
      )
      expect(app.router.currentRoute.value.query.arrangement).toBe(ARRANGEMENT)
      buttonNamed(t('action.keepEditing')).click()
      await app.settle()
      const copied = (await tables().arrangements.toArray()).find(
        (item) => ![ARRANGEMENT, SECOND].includes(item.id),
      )
      expect(app.router.currentRoute.value.query.arrangement).toBe(copied?.id)
    } finally {
      copy.release()
      tables().arrangements.hook('updating').unsubscribe(refuse)
    }
  })

  it('a copy that fails after the musician moved on is still announced (Opus R4)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const first = await visualEditor()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(operations, 'addArrangementFrom').mockImplementationOnce(async () => {
      await gate
      return { kind: 'failed' }
    })
    await saveAsNew()
    await app.settle()
    await app.router.replace({ query: { arrangement: SECOND } })
    await newVisualEditor(first)
    release()
    await app.settle()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      t(failureKey('failed', 'form')),
    )
  })

  it('Sections lets go of a refusal once a later change goes in (Neon R4)', async () => {
    const source = 'Intro\r{start_of_verse}\nVerse\n{end_of_verse}\n\nChorus'
    const wrapper = mount(SectionsPanel, {
      global: { plugins: [createPinia()] },
      props: { text: source, parsed: parseChart(source), cursorLine: null },
      attachTo: document.body,
    })
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: t('section.verse') })}"]`)
      .trigger('click')
    await nextTick()
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')
    if (dialog === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), dialog).click()
    await nextTick()
    expect(wrapper.text()).toContain(t('sections.lineEnding'))
    // Duplicating keeps every break apart here, so it goes in.
    await wrapper
      .get(`[aria-label="${format('action.duplicateSection', { name: t('section.verse') })}"]`)
      .trigger('click')
    await nextTick()
    expect(wrapper.emitted('change')).toHaveLength(1)
    expect(wrapper.text()).not.toContain(t('sections.lineEnding'))
    wrapper.unmount()
  })
})

describe('the chart editor, round 5 regressions', () => {
  it('asks before leaving a chart deleted elsewhere, even with nothing typed (Sol R5)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const original = docText(editor.state.doc)
    const row = await tables().arrangements.get(ARRANGEMENT)
    if (row === undefined) throw new Error('no chart')
    await tables().arrangements.put({
      ...row,
      localRev: localRevOf(row) + 1,
      deletedAt: Date.now(),
    })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    })
    expect(docText(editor.state.doc)).toBe(original)
    document.querySelector<HTMLAnchorElement>('[data-testid="editor-done"]')?.click()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')?.textContent).toContain(
        t('confirm.leave.conflictBody'),
      )
    })
    expect(app.router.currentRoute.value.name).toBe('song-chart')
  })

  it('a copy that fails after a change elsewhere still asks before leaving (Sol R5)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(operations, 'addArrangementFrom').mockImplementationOnce(async () => {
      await gate
      return { kind: 'failed' }
    })
    await saveAsNew()
    await app.settle()
    const row = await tables().arrangements.get(ARRANGEMENT)
    if (row === undefined) throw new Error('no chart')
    await tables().arrangements.put({ ...row, localRev: localRevOf(row) + 1, source: '[F]Theirs' })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    })
    release()
    await app.settle()
    const picker = document.querySelector<HTMLSelectElement>('[data-testid="editor-arrangement"]')
    if (picker === null) throw new Error('no arrangement picker')
    picker.value = SECOND
    picker.dispatchEvent(new Event('change'))
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(t('confirm.leave.title'))
    })
    expect(app.router.currentRoute.value.query.arrangement).toBe(ARRANGEMENT)
  })

  it('a clean second chart still takes live updates while the first one’s copy is written (Sol R5)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const first = await visualEditor()
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      await app.router.replace({ query: { arrangement: SECOND } })
      const next = await newVisualEditor(first)
      const secondMenu = await openEditorMenu()
      expect(
        secondMenu
          .querySelector<HTMLElement>('[data-testid="save-as-arrangement"]')
          ?.hasAttribute('data-disabled'),
      ).toBe(false)
      const row = await tables().arrangements.get(SECOND)
      if (row === undefined) throw new Error('no chart')
      await tables().arrangements.put({
        ...row,
        localRev: localRevOf(row) + 1,
        source: '[F]Their second take',
      })
      await app.settle()
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(3)
      })
      await app.settle()
      expect(document.querySelector('[data-testid="editor-conflict"]')).toBeNull()
      expect(docText(next.state.doc)).toBe('[F]Their second take')
    } finally {
      copy.release()
    }
  })

  it('Sections lets go of a refusal once a dragged move goes in (Opus R5)', async () => {
    const source = '{sov: Verse 1}\n[G]a\n{eov}\n{soc}\n[C]b\n{eoc}'
    const wrapper = mount(SectionsPanel, {
      global: { plugins: [createPinia()] },
      props: { text: source, parsed: parseChart(source), cursorLine: null },
      attachTo: document.body,
    })
    // A refusal first: the chart changed while the delete dialog was open.
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: 'Verse 1' })}"]`)
      .trigger('click')
    await nextTick()
    const changed = `{c: new}\n${source}`
    await wrapper.setProps({ text: changed, parsed: parseChart(changed) })
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')
    if (dialog === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), dialog).click()
    await nextTick()
    expect(wrapper.text()).toContain(t('sections.changedMeanwhile'))
    const rows = wrapper.findAll('[data-testid="section-row"]')
    await rows[0]?.trigger('dragstart')
    await rows[1]?.trigger('drop')
    await nextTick()
    expect(wrapper.emitted('change')).toHaveLength(1)
    expect(wrapper.text()).not.toContain(t('sections.changedMeanwhile'))
    wrapper.unmount()
  })
})

describe('the chart editor, round 6 regressions', () => {
  it('the switch dialog checks again when a conflict arrives after it opened, and says why (Sol, Neon, Opus R6)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    const pinia = getActivePinia()
    if (pinia === undefined) throw new Error('no pinia')
    const switching = vi.spyOn(app.account, 'switchAccount').mockResolvedValue('switched')
    const dialog = mount(SwitchAccountDialog, {
      props: { open: true },
      global: { plugins: [pinia] },
      attachTo: document.body,
    })
    const held = format('switch.conflictChart', { title: 'Corazón Abierto' })
    await vi.waitFor(
      () => {
        expect(document.querySelector('[data-testid="switch-confirm"]')).not.toBeNull()
        expect(document.querySelector('[data-testid="switch-checking"]')).toBeNull()
      },
      { timeout: 8000 },
    )
    expect(document.querySelector('[data-testid="switch-dialog"]')?.textContent).not.toContain(held)
    await deleteElsewhere()
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await vi.waitFor(
      () => {
        const shown = document.querySelector('[data-testid="switch-dialog"]')?.textContent
        expect(shown).toContain(held)
        expect(shown).not.toContain(format('switch.unsavedChart', { title: 'Corazón Abierto' }))
      },
      { timeout: 8000 },
    )
    expect(document.querySelector('[data-testid="switch-export-chart"]')).not.toBeNull()
    expect(switching).not.toHaveBeenCalled()
    dialog.unmount()
  }, 20_000)

  it('a switch made elsewhere keeps the chart a conflict holds, for its owner only (Sol R6)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    const source = await deleteElsewhere()
    await app.switchTo(BOB)
    expect(
      recoveryFor({ userId: ALICE.id, libraryId: ALICE.library }, songId(1), ARRANGEMENT)?.text,
    ).toBe(source)
    expect(
      recoveryFor({ userId: BOB.id, libraryId: BOB.library }, songId(1), ARRANGEMENT),
    ).toBeUndefined()
  })

  it('closing the tab asks while a conflict holds the chart, with nothing typed (Opus R6)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    const before = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(before)
    expect(before.defaultPrevented).toBe(false)
    await deleteElsewhere()
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(true)
  })
})

describe('the chart editor, round 7 regressions', () => {
  it('a chart deleted elsewhere while a confirmed switch waits makes it ask again, naming the chart (Sol R7)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    const dialog = await openSwitchDialog()
    // The switch waits on the network; another tab deletes the chart meanwhile, and the outbox
    // count can stay the same. The check just before the switch reads storage, not the screen.
    const switching = vi
      .spyOn(app.account, 'switchAccount')
      .mockImplementation(async (_user, _outbox, _from, _library, stillAsShown) => {
        const row = await tables().arrangements.get(ARRANGEMENT)
        if (row === undefined) throw new Error('no chart')
        await tables().arrangements.put({
          ...row,
          localRev: localRevOf(row) + 1,
          deletedAt: Date.now(),
        })
        return (await stillAsShown()) ? 'switched' : 'ask-again'
      })
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await vi.waitFor(
      () => {
        expect(document.querySelector('[data-testid="switch-dialog"]')?.textContent).toContain(
          format('switch.conflictChart', { title: 'Corazón Abierto' }),
        )
      },
      { timeout: 8000 },
    )
    expect(switching).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-testid="switch-export-chart"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    dialog.unmount()
  }, 20_000)

  it('a confirmed switch keeps a chart that fell into a conflict its warning never showed (Sol R7)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    const dialog = await openSwitchDialog()
    let source = ''
    vi.spyOn(app.account, 'switchAccount').mockImplementation(async () => {
      // The deletion arrives after the last check, as the switch happens.
      source = await deleteElsewhere()
      await app?.switchTo(BOB)
      return 'switched'
    })
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await vi.waitFor(() => {
      expect(
        recoveryFor({ userId: ALICE.id, libraryId: ALICE.library }, songId(1), ARRANGEMENT)?.text,
      ).toBe(source)
    })
    expect(
      recoveryFor({ userId: BOB.id, libraryId: BOB.library }, songId(1), ARRANGEMENT),
    ).toBeUndefined()
    dialog.unmount()
  }, 20_000)

  it('kept text for a song deleted elsewhere can still be exported from its screen (Sol R7)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(1)}/chart`, { shell: true })
    const editor = await visualEditor()
    const current = await tables().songs.get(songId(1))
    if (current === undefined) throw new Error('missing')
    await tables().songs.put({ ...current, deletedAt: Date.now() })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    })
    typeAt(editor, LYRIC, 'kept ')
    await app.switchTo(BOB)
    const kept = recoveryFor({ userId: ALICE.id, libraryId: ALICE.library }, songId(1), ARRANGEMENT)
    expect(kept?.text).toContain('[G]kept Te doy')
    // Another account's screen for that address never offers it.
    expect(document.querySelector('[data-testid="editor-orphan"]')).toBeNull()
    await app.switchBack()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="editor-orphan"]')?.textContent).toContain(
        format('editor.recoveryDeleted', { title: 'Corazón Abierto' }),
      )
    })
    expect(document.body.textContent).toContain(t('song.notFound'))
    const saved = vi.spyOn(download, 'saveFile').mockImplementation(() => undefined)
    buttonNamed(t('action.exportCopy')).click()
    await vi.waitFor(() => {
      expect(saved).toHaveBeenCalledOnce()
    })
    const file = saved.mock.calls[0]?.[0]
    if (file === undefined) throw new Error('nothing exported')
    expect(file.name).toBe('Corazón Abierto.chordpro')
    expect(new TextDecoder().decode(await file.blob.arrayBuffer())).toBe(kept?.text)
    buttonNamed(t('action.discard')).click()
    await app.settle()
    expect(document.querySelector('[data-testid="editor-orphan"]')).toBeNull()
    expect(
      recoveryFor({ userId: ALICE.id, libraryId: ALICE.library }, songId(1), ARRANGEMENT),
    ).toBeUndefined()
    // Nothing brings the song back.
    expect((await tables().songs.get(songId(1)))?.deletedAt).not.toBeNull()
  }, 20_000)
})

describe('the chart editor, round 8 regressions', () => {
  it('a second Switch while one runs starts nothing, and the chart stays read-only until it ends (Sol R8)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    const dialog = await openSwitchDialog()
    let finish: (outcome: SwitchOutcome) => void = () => undefined
    const switching = vi.spyOn(app.account, 'switchAccount').mockReturnValue(
      new Promise<SwitchOutcome>((resolve) => {
        finish = resolve
      }),
    )
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await app.settle()
    expect(switching).toHaveBeenCalledOnce()
    expect(editor.isEditable).toBe(false)
    // Opened again while it runs: its Switch waits for the one already running.
    await dialog.setProps({ open: false })
    await dialog.setProps({ open: true })
    await vi.waitFor(
      () => {
        expect(document.querySelector('[data-testid="switch-checking"]')).toBeNull()
        expect(
          document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.disabled,
        ).toBe(true)
      },
      { timeout: 8000 },
    )
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await app.settle()
    expect(switching).toHaveBeenCalledOnce()
    expect(editor.isEditable).toBe(false)
    // The first one ends without switching: now the chart is writable, and Switch is offered again.
    finish('not-switched')
    await app.settle()
    expect(editor.isEditable).toBe(true)
    expect(
      document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.disabled,
    ).toBe(false)
    dialog.unmount()
  }, 20_000)
})

describe('the chart editor, round 9 regressions', () => {
  it('a chart left mid-parse never shows its key or sections on the next one (Sol R9)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const first = await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    // Typed in G, then straight to the D arrangement, inside the 150 ms the parse waits.
    typeAt(first, LYRIC, 'x')
    await app.router.replace({ query: { arrangement: SECOND } })
    await newVisualEditor(first)
    await waitPast(400)
    expect(document.querySelector('[data-testid="palette-based-on"]')?.textContent).toContain(
      format('palette.basedOnKey', { key: 'D' }),
    )
  })

  it('a switch that fails to run frees the chart and every Switch (Opus, Neon R9)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    app.account.mismatch = { email: BOB.email, userId: BOB.id }
    const dialog = await openSwitchDialog()
    const switching = vi
      .spyOn(app.account, 'switchAccount')
      .mockRejectedValueOnce(new Error('lock lost'))
    document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.click()
    await app.settle()
    expect(switching).toHaveBeenCalledOnce()
    expect(editor.isEditable).toBe(true)
    await dialog.setProps({ open: false })
    await dialog.setProps({ open: true })
    await vi.waitFor(
      () => {
        expect(
          document.querySelector<HTMLButtonElement>('[data-testid="switch-confirm"]')?.disabled,
        ).toBe(false)
      },
      { timeout: 8000 },
    )
    dialog.unmount()
  }, 20_000)

  it('a palette chord at the very start of a Source chart goes after its BOM (Sol R9)', async () => {
    const withBom = '\uFEFF[G]Hola'
    app = await libraryApp(
      [song(1, { title: 'Luz', language: 'es' }), chart(1, 1, withBom)],
      `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`,
      { shell: true },
    )
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    let view: EditorView | undefined
    await vi.waitFor(() => {
      view = sourceView()
    })
    if (view === undefined) throw new Error('no Source view')
    view.dispatch({ selection: { anchor: 0 } })
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const chord = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="palette-chord"]'),
    ].find((button) => button.textContent.trim() === 'G')
    if (chord === undefined) throw new Error('no G in the palette')
    chord.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="palette-insert"]')?.click()
    await app.settle()
    expect(view.state.sliceDoc()).toBe('\uFEFF[G][G]Hola')
    expect(view.state.selection.main.head).toBe('\uFEFF[G]'.length)
  })
})

describe('the chart editor, round 10 regressions', () => {
  it('a Delete Section opened on one arrangement can’t be confirmed on an identical one (Sol R10)', async () => {
    const source = '{sov: Verse 1}\n[G]First line\n{eov}\n\n{soc}\n[C]Chorus\n{eoc}'
    app = await libraryApp(
      [song(1), chart(1, 1, source), chart(2, 1, source, 'Copy')],
      `/songs/${songId(1)}/chart?arrangement=${SECOND}`,
      { shell: true },
    )
    await visualEditor()
    await app.router.push({ query: { arrangement: ARRANGEMENT } })
    const first = await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-sections"]')?.click()
    await nextTick()
    const label = format('action.deleteSection', { name: 'Verse 1' })
    document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click()
    await nextTick()
    expect(document.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull()
    // Back to the identical copy, with the dialog still asking about the first one.
    app.router.back()
    await vi.waitFor(() => {
      expect(app?.router.currentRoute.value.query.arrangement).toBe(SECOND)
    })
    await newVisualEditor(first)
    const stillOpen = document.querySelector('[data-testid="confirm-dialog"]')
    if (stillOpen !== null) buttonNamed(t('action.delete'), stillOpen).click()
    await waitPast(1200)
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(source)
    expect((await tables().arrangements.get(SECOND))?.source).toBe(source)
  })

  it('a palette chord never splits an escaped bracket in Source (Sol R10)', async () => {
    const source = '{key: G}\nVamos \\[juntos\\]'
    app = await libraryApp(
      [song(1, { title: 'Luz' }), chart(1, 1, source)],
      `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`,
      { shell: true },
    )
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    let view: EditorView | undefined
    await vi.waitFor(() => {
      view = sourceView()
    })
    if (view === undefined) throw new Error('no Source view')
    // Between the `\\` and the `[` it escapes.
    view.dispatch({ selection: { anchor: source.indexOf('[') } })
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const chord = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="palette-chord"]'),
    ].find((button) => button.textContent.trim() === 'G')
    if (chord === undefined) throw new Error('no G in the palette')
    chord.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="palette-insert"]')?.click()
    await saved()
    const stored = (await tables().arrangements.get(ARRANGEMENT))?.source ?? ''
    expect(stored).toBe('{key: G}\nVamos [G]\\[juntos\\]')
    const line = parseChart(stored).chartLines[1]
    expect(
      line?.kind === 'lyrics' &&
        line.tokens.filter((token) => token.kind === 'chord').map((token) => token.chord.raw),
    ).toEqual(['G'])
  })
})

describe('the chart editor, round 11 regressions', () => {
  it('a Sections dialog opened before a copy finishes doesn’t act on the copy (Sol R11)', async () => {
    const source = '{sov: Verse 1}\n[G]First line\n{eov}\n\n{soc}\n[C]Chorus\n{eoc}'
    app = await libraryApp(
      [song(1), chart(1, 1, source)],
      `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`,
      { shell: true },
    )
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-sections"]')?.click()
    await nextTick()
    const copy = holdNext('addArrangementFrom')
    try {
      await saveAsNew()
      await vi.waitFor(() => {
        expect(copy.spy).toHaveBeenCalledOnce()
      })
      const label = format('action.deleteSection', { name: 'Verse 1' })
      document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click()
      await nextTick()
      expect(document.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull()
      copy.release()
      await vi.waitFor(async () => {
        expect(await tables().arrangements.count()).toBe(2)
      })
      await app.settle()
      // The copy is open now: the dialog asked about the original, so it's gone.
      const stillOpen = document.querySelector('[data-testid="confirm-dialog"]')
      if (stillOpen !== null) buttonNamed(t('action.delete'), stillOpen).click()
      await waitPast(1200)
      const all = await tables().arrangements.toArray()
      expect(all.map((entry) => entry.source)).toEqual([source, source])
    } finally {
      copy.release()
    }
  })
})

describe('the chart editor, round 12 regressions', () => {
  /** Holds the Settings screen's code until the returned release runs, or fails it. */
  function holdSettings(on: LibraryApp) {
    const route = on.router.getRoutes().find((entry) => entry.name === 'settings')
    const components = route?.components
    if (components?.default === undefined) throw new Error('no settings route')
    const load = components.default as () => Promise<unknown>
    let release: () => void = () => undefined
    let fail: () => void = () => undefined
    const gate = new Promise<void>((resolve, reject) => {
      release = resolve
      fail = () => {
        reject(new Error('offline'))
      }
    })
    const loader = vi.fn(async () => {
      await gate
      return load()
    })
    components.default = loader as never
    return {
      loader,
      release: () => {
        release()
      },
      fail: () => {
        fail()
      },
    }
  }

  it('an approved leave holds the chart until it’s gone, so nothing typed while the next screen loads is lost (Astra R12)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'early words ')
    const mine = docText(editor.state.doc)
    const settings = holdSettings(app)
    try {
      const going = app.router.push('/settings')
      await vi.waitFor(() => {
        expect(settings.loader).toHaveBeenCalledOnce()
      })
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(mine)
      typeAt(editor, LYRIC, 'late words ')
      await nextTick()
      // Refused: the chart shows what was saved, and nothing waits to be lost.
      expect(docText(editor.state.doc)).toBe(mine)
      expect(
        document.querySelector('[data-testid="save-status"]')?.getAttribute('data-state'),
      ).not.toBe('unsaved')
      settings.release()
      await going
      expect(app.router.currentRoute.value.name).toBe('settings')
      await waitPast(1000)
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(mine)
    } finally {
      settings.release()
    }
  })

  it('a leave that fails gives the chart back to edit (Astra R12)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const settings = holdSettings(app)
    const going = app.router.push('/settings').catch(() => undefined)
    await vi.waitFor(() => {
      expect(settings.loader).toHaveBeenCalledOnce()
    })
    settings.fail()
    await going
    await app.settle()
    expect(app.router.currentRoute.value.name).toBe('song-chart')
    typeAt(editor, LYRIC, 'still mine ')
    await nextTick()
    expect(docText(editor.state.doc)).toContain('still mine ')
    await saved()
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toContain('still mine ')
  })

  it('restoring a conflict twice, with a switch between, never autosaves over the newer chart (Astra R12)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'my unsaved lyric ')
    const mine = docText(editor.state.doc)
    const alice = tables()
    const current = await alice.arrangements.get(ARRANGEMENT)
    if (current === undefined) throw new Error('missing arrangement')
    await alice.arrangements.put({
      ...current,
      source: '[E]Another window',
      localRev: localRevOf(current) + 1,
    })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    })
    for (const other of [BOB, CAROL]) {
      await app.switchTo(other)
      await app.switchBack()
      await vi.waitFor(() => {
        expect(document.querySelector('[data-testid="restore-recovery"]')).not.toBeNull()
      })
      document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')?.click()
      await app.settle()
      expect(docText((await visualEditor()).state.doc)).toBe(mine)
      // Still a conflict, every time: the musician chooses what happens to the other version.
      expect(document.querySelector('[data-testid="editor-conflict"]')).not.toBeNull()
    }
    await waitPast(1100)
    expect((await alice.arrangements.get(ARRANGEMENT))?.source).toBe('[E]Another window')
  }, 15000)

  it('a recovered save’s Saved goes once the next write is under way (Astra R12)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const savedShown = () =>
      [...document.querySelectorAll('[role="status"]')].some(
        (entry) => entry.textContent.trim() === t('save.saved'),
      )
    vi.spyOn(operations, 'saveChart').mockResolvedValueOnce({ kind: 'failed' })
    typeAt(editor, LYRIC, 'one')
    await vi.waitFor(
      () => {
        expect(
          document.querySelector('[data-testid="save-status"]')?.getAttribute('data-state'),
        ).toBe('failed')
      },
      { timeout: 2500 },
    )
    buttonNamed(t('save.failed')).click()
    await saved()
    expect(savedShown()).toBe(true)
    vi.mocked(operations.saveChart).mockResolvedValueOnce({ kind: 'storage-full' })
    typeAt(editor, LYRIC, 'two')
    await nextTick()
    expect(savedShown()).toBe(false)
    await vi.waitFor(
      () => {
        expect(
          document.querySelector('[data-testid="save-status"]')?.getAttribute('data-state'),
        ).toBe('failed')
      },
      { timeout: 2500 },
    )
    expect(savedShown()).toBe(false)
  })

  it('the palette never removes text where Source’s last word on a chord is out of date (Opus R12)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    await vi.waitFor(() => sourceView())
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    // A chord context whose span no longer holds that chord, as if it arrived late.
    const at = FIRST_SOURCE.indexOf('Te doy')
    app.wrapper.findComponent(SourceEditor).vm.$emit('context', {
      kind: 'chord',
      line: 2,
      inner: 'C',
      from: at,
      to: at + 3,
    })
    await nextTick()
    const remove = document.querySelector<HTMLButtonElement>('[data-testid="palette-remove"]')
    expect(remove?.disabled).toBe(false)
    remove?.click()
    await waitPast(1000)
    expect(sourceView().state.sliceDoc()).toBe(FIRST_SOURCE)
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(FIRST_SOURCE)
  })

  it('a leave cancelled by a newer navigation releases the hold so editing works again (Opus R13)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const settings = holdSettings(app)
    try {
      const going = app.router.push('/settings')
      await vi.waitFor(() => {
        expect(settings.loader).toHaveBeenCalledOnce()
      })
      // A newer navigation back to the current route cancels the in-flight leave through afterEach.
      await app.router.push(app.router.currentRoute.value.fullPath)
      settings.release()
      await going
      await app.settle()
      expect(app.router.currentRoute.value.name).toBe('song-chart')
      typeAt(editor, LYRIC, 'back to editing ')
      await nextTick()
      expect(docText(editor.state.doc)).toContain('back to editing ')
      await saved()
      expect((await tables().arrangements.get(ARRANGEMENT))?.source).toContain('back to editing ')
    } finally {
      settings.release()
    }
  })

  it('leaving Restore or Discard undecided does not erase an earlier kept draft on a second switch (Astra R13)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const first = await visualEditor()
    typeAt(first, LYRIC, 'first verse ')
    const firstDraft = docText(first.state.doc)
    vi.spyOn(operations, 'saveChart').mockResolvedValue({ kind: 'storage-full' })
    await vi.waitFor(
      () => {
        expect(
          document.querySelector('[data-testid="save-status"]')?.getAttribute('data-state'),
        ).toBe('failed')
      },
      { timeout: 2500 },
    )
    await app.switchTo(BOB)
    await app.switchBack()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="restore-recovery"]')).not.toBeNull()
    })
    // Leave Restore/Discard undecided and write a second draft that also fails to save.
    const second = await visualEditor()
    typeAt(second, LYRIC, 'second verse ')
    const secondDraft = docText(second.state.doc)
    await vi.waitFor(
      () => {
        expect(
          document.querySelector('[data-testid="save-status"]')?.getAttribute('data-state'),
        ).toBe('failed')
      },
      { timeout: 2500 },
    )
    await app.switchTo(CAROL)
    await app.switchBack()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="restore-recovery"]')).not.toBeNull()
    })
    const available = recoveriesOf({ userId: ALICE.id, libraryId: ALICE.library }, songId(1)).map(
      (entry) => entry.text,
    )
    expect(available).toEqual([secondDraft, firstDraft])
    // Discarding the newer draft reveals the earlier one so the musician can still restore it.
    const discard = buttonNamed(
      t('action.discard'),
      document.querySelector('[data-testid="editor-recovery"]') ?? document,
    )
    discard.click()
    await nextTick()
    expect(document.querySelector('[data-testid="restore-recovery"]')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')?.click()
    await nextTick()
    expect(docText((await visualEditor()).state.doc)).toBe(firstDraft)
  }, 15000)

  it('a timed-out manual save during a storage reconnect still saves once storage reopens (Astra R13)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    const handle = app.library.access()?.library() ?? null
    if (handle === null) throw new Error('no handle')
    handle.markUnavailable()
    typeAt(editor, LYRIC, 'keep on reconnect ')
    const expected = docText(editor.state.doc)
    editor.commands.keyboardShortcut('Mod-s')
    await waitPast(5200)
    await handle.open()
    await vi.waitFor(() => {
      expect(handle.state).toBe('open')
    })
    await saved()
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(expected)
  }, 15000)

  it('another window creating a song’s first chart does not cancel an approved leave (Astra, Opus R13)', async () => {
    app = await libraryApp(LIBRARY, `/songs/${songId(3)}/chart`, { shell: true })
    await visualEditor()
    const settings = holdSettings(app)
    try {
      const going = app.router.push('/settings')
      await vi.waitFor(() => {
        expect(settings.loader).toHaveBeenCalledOnce()
      })
      const deps = app.library.writeDepsFor(app.library.session)
      if (deps === null) throw new Error('no owner')
      const created = await operations.saveChart(deps, {
        songId: songId(3),
        target: { kind: 'first', name: 'Original' },
        source: '[D]Other window',
      })
      expect(created.kind).toBe('ok')
      await app.settle()
      settings.release()
      await going
      expect(app.router.currentRoute.value.name).toBe('settings')
    } finally {
      settings.release()
    }
  })

  it('a chosen palette key survives closing and reopening the mobile Chords panel, and resets on a new chart (Astra R13)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    const toggle = () => {
      document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    }
    toggle()
    await nextTick()
    const select = document.querySelector<HTMLSelectElement>('[data-testid="palette-key"]')
    if (select === null) throw new Error('no palette key select')
    select.value = 'D'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    expect(document.querySelector('[data-testid="palette-based-on"]')?.textContent).toContain(
      format('palette.basedOnKey', { key: 'D' }),
    )
    toggle()
    await nextTick()
    toggle()
    await nextTick()
    expect(document.querySelector('[data-testid="palette-based-on"]')?.textContent).toContain(
      format('palette.basedOnKey', { key: 'D' }),
    )
    // Switching to another arrangement starts a fresh session with its own key (D).
    await app.router.replace({ query: { arrangement: SECOND } })
    await app.settle()
    const nextSelect = document.querySelector<HTMLSelectElement>('[data-testid="palette-key"]')
    expect(nextSelect?.value).toBe('')
  })

  it('restoring a stacked recovery waits for it to settle before offering the next draft (Astra, Opus R14)', async () => {
    const owner = { userId: ALICE.id, libraryId: ALICE.library }
    app = await libraryApp(TWO, '/library', { shell: true })
    const record = await tables().arrangements.get(ARRANGEMENT)
    if (record === undefined) throw new Error('missing arrangement')
    const base = {
      owner,
      songId: songId(1),
      arrangementId: ARRANGEMENT,
      title: 'Song',
      baseRev: localRevOf(record),
      baseText: record.source,
    }
    keep({ ...base, text: 'older draft' })
    keep({ ...base, text: 'newer draft' })
    await app.router.push(`/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`)
    const ed = await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="restore-recovery"]')?.click()
    await nextTick()
    expect(docText(ed.state.doc)).toBe('newer draft')
    // Banner hides while the restored draft is still unsaved, so a second click cannot overwrite it.
    expect(document.querySelector('[data-testid="restore-recovery"]')).toBeNull()
    await saved()
    expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe('newer draft')
    // Once saved, the older draft is offered again as a conflict against the newly saved chart.
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="restore-recovery"]')).not.toBeNull()
    })
  })

  it('Source autocomplete honors the session palette key even after the mobile palette closes (Astra R14)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const select = document.querySelector<HTMLSelectElement>('[data-testid="palette-key"]')
    if (select === null) throw new Error('no palette key select')
    select.value = 'D'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    document.querySelector<HTMLButtonElement>('[data-testid="mode-source"]')?.click()
    await vi.waitFor(() => sourceView())
    const view = sourceView()
    const end = view.state.doc.length
    view.dispatch({
      changes: { from: end, insert: ' [' },
      selection: { anchor: end + 2 },
      userEvent: 'input.type',
    })
    const { startCompletion, currentCompletions } = await import('@codemirror/autocomplete')
    startCompletion(view)
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBeGreaterThan(0)
    })
    expect(currentCompletions(view.state).map((entry) => entry.label)).toContain('F#m')
  })

  it('autosave resumes once the device registry reopens on its own (Astra R14)', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const ed = await visualEditor()
    const reg = app.enrolled.registry
    reg.markUnavailable()
    expect(app.library.access()?.library()?.state).toBe('open')
    const spy = vi.spyOn(operations, 'saveChart')
    typeAt(ed, LYRIC, 'registry returns ')
    const expected = docText(ed.state.doc)
    await vi.waitFor(
      () => {
        expect(spy).toHaveBeenCalledOnce()
      },
      { timeout: 3000 },
    )
    expect(await spy.mock.results[0]?.value).toEqual({ kind: 'stale', reason: 'closed' })
    expect(await reg.open()).toBe('open')
    await app.settle()
    await vi.waitFor(
      async () => {
        expect((await tables().arrangements.get(ARRANGEMENT))?.source).toBe(expected)
      },
      { timeout: 2500 },
    )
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

  it('keeps Song actions in a grouped menu and tucks full metadata into collapsible Details', async () => {
    const detailed = [
      song(1, { title: 'Vamos A Cantar', notes: 'Slow down on the bridge.' }),
      chart(
        1,
        1,
        '{title: Vamos A Cantar}\n{artist: Chris Tomlin}\n{key: D#}\n{tempo: 145}\n{time: 4/4}\n{copyright: 2008 Rising Springs Music}\n[D#]Amamos todo de ti',
      ),
    ]
    app = await libraryApp(detailed, `/songs/${songId(1)}`, { shell: true })
    // Concise artist & metadata pills show inline while full details panel stays collapsed until toggled.
    expect(app.wrapper.get('[data-testid="song-artist"]').text()).toBe('Chris Tomlin')
    expect(app.wrapper.get('[data-testid="song-key-pill"]').text()).toBe('D#')
    expect(app.wrapper.get('[data-testid="song-tempo-pill"]').text()).toBe('145')
    expect(app.wrapper.get('[data-testid="song-time-pill"]').text()).toBe('4/4')
    expect(document.querySelector('[data-testid="song-details-panel"]')).toBeNull()
    expect(document.querySelector('[data-testid="tab-bar"]')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-details"]')?.click()
    await nextTick()
    const detailsPanel = document.querySelector('[data-testid="song-details-panel"]')
    expect(detailsPanel?.textContent).toContain('2008 Rising Springs Music')
    expect(detailsPanel?.textContent).toContain('Slow down on the bridge.')
    // Grouped dropdown menu exposes Song, Arrangement, and Export sections.
    document.querySelector<HTMLButtonElement>('[data-testid="song-more"]')?.click()
    await nextTick()
    const menu = document.querySelector('[data-testid="song-menu"]')
    expect(menu?.textContent).toContain(t('song.group.song'))
    expect(menu?.textContent).toContain(t('song.group.arrangement'))
    expect(menu?.textContent).toContain(t('song.group.export'))
    expect(menu?.textContent).toContain(t('action.editDetails'))
    expect(menu?.textContent).toContain(t('export.chordpro'))
  })
})

describe('mobile editor layout and panel behavior', () => {
  it('hides the bottom tab bar on the chart editor route and restores it on other routes', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}`, { shell: true })
    expect(document.querySelector('[data-testid="tab-bar"]')).not.toBeNull()
    await app.router.push(`/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`)
    await app.settle()
    expect(document.querySelector('[data-testid="tab-bar"]')).toBeNull()
    await app.router.push('/library')
    await app.settle()
    expect(document.querySelector('[data-testid="tab-bar"]')).not.toBeNull()
  })

  it('keeps mobile Chords and Sections mutually exclusive and closes Chords after inserting a chord', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    typeAt(editor, LYRIC, 'a')
    // Opening Chords then Sections closes Chords; opening Chords again closes Sections.
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    expect(document.querySelector('[data-testid="chord-palette"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="sections-panel"]')).toBeNull()

    document.querySelector<HTMLButtonElement>('[data-testid="toggle-sections"]')?.click()
    await nextTick()
    expect(document.querySelector('[data-testid="sections-panel"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="chord-palette"]')).toBeNull()

    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    expect(document.querySelector('[data-testid="chord-palette"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="sections-panel"]')).toBeNull()

    // Picking and inserting a chord auto-closes the mobile Chords panel.
    const chordButton = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="palette-chord"]'),
    ].find((entry) => entry.textContent.trim() === 'Em')
    if (chordButton === undefined) throw new Error('no Em chord')
    chordButton.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="palette-insert"]')?.click()
    await nextTick()
    expect(document.querySelector('[data-testid="chord-palette"]')).toBeNull()
    expect(docText(editor.state.doc)).toContain('[Em]')

    // Pressing Escape on a suggestion button inside mobile Chords dismisses the panel.
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const suggestion = document.querySelector<HTMLButtonElement>('[data-testid="palette-chord"]')
    if (suggestion === null) throw new Error('no chord suggestion')
    suggestion.focus()
    suggestion.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.querySelector('[data-testid="chord-palette"]')).toBeNull()
  })

  it('typing after replacing a chord in mobile Visual keeps the replacement chord', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    const editor = await visualEditor()
    // Select the existing [C] chord node, open Chords, and replace it with [Em].
    let chordPos = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'chord' && node.attrs.inner === 'C') chordPos = pos
    })
    if (chordPos < 0) throw new Error('no [C] chord')
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, chordPos)),
    )
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const em = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="palette-chord"]'),
    ].find((entry) => entry.textContent.trim() === 'Em')
    if (em === undefined) throw new Error('no Em chord')
    em.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="palette-replace"]')?.click()
    await nextTick()
    expect(document.querySelector('[data-testid="chord-palette"]')).toBeNull()
    // Selection collapsed to a text caret right after [Em], so typing inserts after it.
    expect(editor.state.selection instanceof TextSelection).toBe(true)
    const { from, to } = editor.state.selection
    editor.view.dispatch(editor.state.tr.insertText('!', from, to))
    expect(docText(editor.state.doc)).toContain('[Em]!razón')
  })

  it('inserting a chord at the end of a long song keeps the caret there even if focus resets selection to the top', async () => {
    const longSource = [
      '{title: Vamos A Cantar}',
      '{key: D#}',
      ...Array.from({ length: 12 }, (_, i) => `[D#]Line ${String(i + 1)} of the song`),
      'Nue',
    ].join('\n')
    app = await libraryApp(
      [song(1, { title: 'Vamos A Cantar' }), chart(1, 1, longSource)],
      `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`,
      { shell: true },
    )
    const editor = await visualEditor()
    // Place the caret at the end of "Nue" on the last line.
    const endPos = positionAt(editor.state.doc, longSource.length)
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(endPos))),
    )
    await nextTick()
    // Simulate iOS Safari resetting selection to the top of the song when `.ce-visual` regains focus.
    const topPos = positionAt(editor.state.doc, '{title: Vamos A Cantar}\n{key: D#}\n'.length)
    const resetToTop = () => {
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(topPos))),
      )
    }
    editor.view.dom.addEventListener('focus', resetToTop, { once: true })
    document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')?.click()
    await nextTick()
    const dSharp = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="palette-chord"]'),
    ].find((entry) => entry.textContent.trim() === 'D#')
    if (dSharp === undefined) throw new Error('no D# chord')
    dSharp.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('[data-testid="palette-insert"]')?.click()
    await nextTick()
    // Subsequent typing must land right after Nue[D#] at the end, never at the top of the song.
    const { from, to } = editor.state.selection
    editor.view.dispatch(editor.state.tr.insertText('vo', from, to))
    expect(docText(editor.state.doc).endsWith('\nNue[D#]vo')).toBe(true)
    expect(docText(editor.state.doc)).not.toContain('vo[D#]Line 1')
  })

  it('Escape on mobile Chords in Preview mode returns focus to the Chords toggle', async () => {
    app = await libraryApp(TWO, `/songs/${songId(1)}/chart?arrangement=${ARRANGEMENT}`, {
      shell: true,
    })
    await visualEditor()
    document.querySelector<HTMLButtonElement>('[data-testid="mode-preview"]')?.click()
    await nextTick()
    const toggle = document.querySelector<HTMLButtonElement>('[data-testid="toggle-chords"]')
    if (toggle === null) throw new Error('no toggle-chords')
    toggle.click()
    await nextTick()
    const suggestion = document.querySelector<HTMLButtonElement>('[data-testid="palette-chord"]')
    if (suggestion === null) throw new Error('no chord suggestion')
    suggestion.focus()
    suggestion.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.querySelector('[data-testid="chord-palette"]')).toBeNull()
    expect(document.activeElement).toBe(toggle)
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
      // Paused for a change elsewhere: never blank while text is unsaved (Opus R1).
      [{ kind: 'changed' }, true, t('save.unsavedShort')],
      [{ kind: 'saving' }, true, t('save.saving')],
      [{ kind: 'failed', reason: 'failed' }, true, t('save.failed')],
      [{ kind: 'failed', reason: 'storage-full' }, true, t('form.storageFull')],
      [{ kind: 'failed', reason: 'invalid' }, true, t('editor.tooLong')],
      [{ kind: 'switched' }, true, t('editor.switched')],
    ] as const
    for (const [state, online, line] of cases) {
      const wrapper = mount(SaveStatus, { props: { state, online } })
      expect(wrapper.text()).toContain(line)
      if (state.kind === 'switched') {
        expect(wrapper.find('button').exists()).toBe(false)
        expect(wrapper.text()).toContain('original account')
      }
      if (state.kind === 'failed') expect(wrapper.text()).toContain(t('action.exportCopy'))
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

  it('SectionsPanel never changes text that no longer reads as the rows it shows (Sol R9, R10, R11)', async () => {
    const left = '{sov: First verse}\n[G]Yo te canto\n{eov}'
    const shown = '{soc}\n[D]Coro nuevo\n{eoc}\n[D]Al final'
    // The parse it's given is behind the text, as for 150 ms after an edit.
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: shown, parsed: parseChart(left), cursorLine: null },
      attachTo: document.body,
    })
    // A two-step change doesn't even start on rows that aren't the text's own.
    const verse = format('action.deleteSection', { name: 'First verse' })
    await wrapper.get(`[aria-label="${verse}"]`).trigger('click')
    await nextTick()
    expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull()
    expect(wrapper.text()).toContain(t('sections.changedMeanwhile'))
    await wrapper
      .get(`[aria-label="${format('action.renameSection', { name: 'First verse' })}"]`)
      .trigger('click')
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await wrapper
      .get(`[aria-label="${format('action.duplicateSection', { name: 'First verse' })}"]`)
      .trigger('click')
    expect(wrapper.emitted('change')).toBeUndefined()
    // Once the parse has caught up, the rows are the text's own and act on it.
    await wrapper.setProps({ parsed: parseChart(shown) })
    const chorus = format('action.deleteSection', { name: t('section.chorus') })
    await wrapper.get(`[aria-label="${chorus}"]`).trigger('click')
    await nextTick()
    const again = document.querySelector('[data-testid="confirm-dialog"]')
    if (again === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), again).click()
    await nextTick()
    const changed = wrapper.emitted('change')?.[0]?.[0]
    expect(changed).toContain('[D]Al final')
    expect(changed).not.toContain('Coro nuevo')
    wrapper.unmount()
  })

  it('a Sections dialog acts on the section it names when the parse catches up while it’s open (Sol, Neon, Opus R11)', async () => {
    const before = '{soc}\n[C]Coro\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}'
    // Typed inside the chorus: the same sections, a parse behind.
    const typed = '{soc}\n[C]Coro nuevo\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}'
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: typed, parsed: parseChart(before), cursorLine: null },
      attachTo: document.body,
    })
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: 'Verse 1' })}"]`)
      .trigger('click')
    await nextTick()
    await wrapper.setProps({ parsed: parseChart(typed) })
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')
    if (dialog === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), dialog).click()
    await nextTick()
    expect(wrapper.emitted('change')?.[0]?.[0]).toBe('{soc}\n[C]Coro nuevo\n{eoc}')
    // A section added while the dialog is open: the dialog lets go rather than act on the wrong one.
    const added = `{sob}\n[D]x\n{eob}\n${typed}`
    await wrapper.setProps({ text: typed, parsed: parseChart(typed) })
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: 'Verse 1' })}"]`)
      .trigger('click')
    await nextTick()
    await wrapper.setProps({ text: added, parsed: parseChart(added) })
    const second = document.querySelector('[data-testid="confirm-dialog"]')
    if (second === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), second).click()
    await nextTick()
    expect(wrapper.emitted('change')).toHaveLength(1)
    expect(wrapper.text()).toContain(t('sections.changedMeanwhile'))
    wrapper.unmount()
  })

  it('a Sections drag starts only on settled rows, and moves only the text it started on (Sol, Neon R11)', async () => {
    const shown = '{soc}\n[C]b\n{eoc}\n{sob}\n[D]x\n{eob}\n{sov: Verse 1}\n[G]a\n{eov}'
    const old = '{soc}\n[C]b\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}'
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: shown, parsed: parseChart(old), cursorLine: null },
      attachTo: document.body,
    })
    const rows = () => wrapper.findAll('[data-testid="section-row"]')
    await rows()[1]?.trigger('dragstart')
    await rows()[0]?.trigger('drop')
    expect(wrapper.emitted('change')).toBeUndefined()
    expect(wrapper.text()).toContain(t('sections.changedMeanwhile'))
    // Settled, then the text changes mid-drag: nothing moves.
    await wrapper.setProps({ parsed: parseChart(shown) })
    await rows()[2]?.trigger('dragstart')
    const edited = shown.replace('[C]b', '[C]bb')
    await wrapper.setProps({ text: edited, parsed: parseChart(edited) })
    await rows()[0]?.trigger('drop')
    expect(wrapper.emitted('change')).toBeUndefined()
    // Settled and unchanged: it moves.
    await rows()[2]?.trigger('dragstart')
    await rows()[0]?.trigger('drop')
    expect(wrapper.emitted('change')?.[0]?.[0]).toBe(
      '{sov: Verse 1}\n[G]a\n{eov}\n{soc}\n[C]bb\n{eoc}\n{sob}\n[D]x\n{eob}',
    )
    wrapper.unmount()
  })

  it('a Sections drag moves nothing if the rows changed and the text changed back meanwhile (Opus R12)', async () => {
    const three = '{soc}\n[C]b\n{eoc}\n{sob}\n[D]x\n{eob}\n{sov: Verse 1}\n[G]a\n{eov}'
    const two = '{soc}\n[C]b\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}'
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: three, parsed: parseChart(three), cursorLine: null },
      attachTo: document.body,
    })
    const rows = () => wrapper.findAll('[data-testid="section-row"]')
    await rows()[2]?.trigger('dragstart')
    await wrapper.setProps({ text: two, parsed: parseChart(two) })
    // Back to the text it started on, with the rows still those of the other text.
    await wrapper.setProps({ text: three })
    await rows()[0]?.trigger('drop')
    expect(wrapper.emitted('change')).toBeUndefined()
    expect(wrapper.text()).toContain(t('sections.changedMeanwhile'))
    wrapper.unmount()
  })

  it('SectionsPanel acts on lagging rows when the text still has those sections (Opus R10)', async () => {
    const before = '{soc}\n[D]Coro\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}'
    const typed = '{soc}\n[D]Coro nuevo\n{eoc}\n{sov: Verse 1}\n[G]a\n{eov}'
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: typed, parsed: parseChart(before), cursorLine: null },
      attachTo: document.body,
    })
    await wrapper
      .get(`[aria-label="${format('action.moveDown', { name: t('section.chorus') })}"]`)
      .trigger('click')
    expect(wrapper.emitted('change')?.[0]?.[0]).toBe(
      '{sov: Verse 1}\n[G]a\n{eov}\n{soc}\n[D]Coro nuevo\n{eoc}',
    )
    wrapper.unmount()
  })

  it('SectionsPanel acts only on the chart its dialog opened on (Sol R1)', async () => {
    const source = '{sov: Verse 1}\n[G]a\n{eov}\n{soc}\n[C]b\n{eoc}'
    const wrapper = mount(SectionsPanel, {
      ...withPinia(),
      props: { text: source, parsed: parseChart(source), cursorLine: null },
      attachTo: document.body,
    })
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: 'Verse 1' })}"]`)
      .trigger('click')
    await nextTick()
    // Another window adds a line before the dialog is confirmed.
    const changed = `{c: new}\n${source}`
    await wrapper.setProps({ text: changed, parsed: parseChart(changed) })
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')
    if (dialog === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), dialog).click()
    await nextTick()
    expect(wrapper.emitted('change')).toBeUndefined()
    expect(wrapper.text()).toContain(t('sections.changedMeanwhile'))
    // Opened again on the text as it is now, it deletes.
    await wrapper
      .get(`[aria-label="${format('action.deleteSection', { name: 'Verse 1' })}"]`)
      .trigger('click')
    await nextTick()
    const again = document.querySelector('[data-testid="confirm-dialog"]')
    if (again === null) throw new Error('no dialog')
    buttonNamed(t('action.delete'), again).click()
    await nextTick()
    expect(wrapper.emitted('change')?.[0]?.[0]).toBe('{c: new}\n{soc}\n[C]b\n{eoc}')
    wrapper.unmount()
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
