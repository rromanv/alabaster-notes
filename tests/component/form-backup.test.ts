import 'fake-indexeddb/auto'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import { parseBackupBytes } from '@/backup/archive'
import { useBackupExport } from '@/backup/use-backup-export'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import { checkpoint, registerDirtyForm, resetUnsaved } from '@/editor/unsaved'
import { remapEvidence, validateEvidence } from '@/backup/evidence'
import { t } from '@/copy'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'
import SetlistDetailView from '@/views/SetlistDetailView.vue'
import SongFormView from '@/views/SongFormView.vue'
import ImportView from '@/views/ImportView.vue'
import { freshReplica } from '../support/replica'

afterEach(() => {
  resetUnsaved()
})

async function setup() {
  const source = await freshReplica()
  const pinia = createPinia()
  setActivePinia(pinia)
  useAccountStore().profile = { ...source.write.session, email: 'local@example.test' }
  useReadinessStore().library = 'complete'
  const library = useLibraryStore()
  library.connect(source.write.access)
  const scope = effectScope()
  const backup = scope.run(useBackupExport)
  if (!backup) throw new Error('Missing backup scope')
  onTestFinished(() => {
    scope.stop()
    library.stop()
    document.body.innerHTML = ''
  })
  return { source, pinia, library, backup }
}

async function enter(id: string, text: string) {
  const input = document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)
  if (!input) throw new Error('Missing field')
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

describe('owned form backup', () => {
  it.each(['new', 'edit'] as const)(
    'keeps the %s song form, its loaded sources and ordered contributor records',
    async (mode) => {
      const { pinia, backup, source } = await setup()
      const { tables, owner } = source
      const songId = crypto.randomUUID(),
        arrangementId = crypto.randomUUID(),
        tagId = crypto.randomUUID(),
        link = crypto.randomUUID()
      const envelope = {
        libraryId: owner.libraryId,
        revision: 1,
        localRev: 1,
        deletedAt: null,
        updatedAt: 1,
      }
      if (mode === 'edit') {
        await tables.songs.add({
          ...envelope,
          id: songId,
          title: 'Prior',
          titleSort: 'prior',
          language: null,
          notes: null,
          isFavorite: 0,
          isDraft: 0,
          isArchived: 0,
        })
        await tables.arrangements.add({
          ...envelope,
          id: arrangementId,
          songId,
          name: 'Old label',
          source: 'Original\r\n',
        })
        await tables.tags.add({ ...envelope, id: tagId, label: 'Box', normalizedLabel: 'box' })
        await tables.songTags.add({ ...envelope, id: link, songId, tagId })
      }
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/songs/new', name: 'song-new', component: SongFormView },
          { path: '/songs/:songId/edit', name: 'song-edit', component: SongFormView },
        ],
      })
      await router.push(mode === 'new' ? '/songs/new' : `/songs/${songId}/edit`)
      const wrapper = mount(RouterView, {
        global: {
          plugins: [pinia, router],
          stubs: { RouterLink: { template: '<a><slot /></a>' } },
        },
        attachTo: document.body,
      })
      onTestFinished(() => {
        wrapper.unmount()
      })
      await vi.waitFor(() => {
        expect(wrapper.find('#field-title').exists()).toBe(true)
      })
      await wrapper.get('#field-title').setValue('  Current ')
      await wrapper.get('#field-tags').setValue(' A, B ')
      if (mode === 'edit') {
        await tables.arrangements.update(arrangementId, {
          source: 'Newer',
          name: 'Changed',
          localRev: 2,
        })
        await tables.tags.update(tagId, { label: 'Later', normalizedLabel: 'later', localRev: 2 })
        await flushPromises()
      }
      const file = await backup.prepareBackup()
      if (!file) throw new Error('Missing backup')
      const parsed = await parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
      const groups = parsed.recovery ?? []
      const form = groups[0]?.form
      if (form?.kind !== 'song') throw new Error('No song form')
      expect(form.entered).toMatchObject({ title: '  Current ', newTags: ' A, B ' })
      expect(form.original.title).toBe(mode === 'edit' ? 'Prior' : '')
      for (const raw of [songId, arrangementId, tagId, link, owner.libraryId])
        expect(JSON.stringify(form)).not.toContain(raw)
      if (mode === 'new') expect(form.sources).toEqual([])
      else {
        expect(form.sources).toMatchObject([
          {
            id: parsed.manifest.songs[0]?.id,
            body: { title: 'Prior', notes: null },
            arrangement: {
              id: parsed.manifest.arrangements[0]?.id,
              name: 'Old label',
              text: 'Original\r\n',
            },
            tags: [
              {
                id: parsed.manifest.tags[0]?.id,
                label: 'Box',
                link: parsed.manifest.songTags[0]?.id,
              },
            ],
          },
        ])
        const again = remapEvidence(groups)[0]?.form
        if (again?.kind !== 'song' || !again.sources[0]) throw new Error('Lost sources')
        expect(again.sources[0].id).not.toBe(form.sources[0]?.id)
        const tag = again.sources[0].tags[0]
        if (!tag) throw new Error('Missing contributor')
        expect(tag.label).toBe('Box')
        tag.id = again.sources[0].id
        expect(() => validateEvidence([{ ...groups[0], form: again }])).toThrow()
        await tables.songTags.update(link, { libraryId: crypto.randomUUID() })
        expect(await file.verify?.()).toBe(false)
        await expect(backup.prepareBackup()).rejects.toThrow()
      }
    },
  )

  it('captures pending paste and debounced card input without flushing it into the review', async () => {
    const { pinia, backup, source } = await setup()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/import', name: 'import', component: ImportView }],
    })
    await router.push('/import')
    const wrapper = mount(RouterView, {
      global: { plugins: [pinia, router], stubs: { RouterLink: { template: '<a><slot /></a>' } } },
      attachTo: document.body,
    })
    onTestFinished(() => {
      wrapper.unmount()
    })
    await flushPromises()
    const capture = async () => {
      const file = await backup.prepareBackup()
      if (!file) throw new Error('Missing file')
      const parsed = await parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
      const form = parsed.recovery?.[0]?.form
      if (form?.kind !== 'import') throw new Error('No import review')
      return { file, form, groups: parsed.recovery ?? [] }
    }
    await enter('import-paste', 'Original text')
    expect((await capture()).form.paste.remaining).toEqual([
      { position: null, text: 'Original text', problem: null },
    ])
    await wrapper.get('[data-testid="review-paste"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="import-card"]').exists()).toBe(true)
    })
    const toggle = wrapper
      .findAll('button')
      .find((button) => button.text() === t('action.editChartText'))
    if (!toggle) throw new Error('No edit control')
    await toggle.trigger('click')
    await enter('import-title', '  Entered title ')
    await enter('import-paste', 'Second input')
    const before = checkpoint()
    await enter('import-card-text', 'Exact edit\n')
    expect(checkpoint()).not.toBe(before)
    const { form, file, groups } = await capture()
    expect(form.paste.remaining[0]?.text).toBe('Second input')
    expect(form.cards).toMatchObject([
      {
        original: 'Original text',
        title: '  Entered title ',
        edited: null,
        pending: 'Exact edit\n',
      },
    ])
    expect(await source.db.table('commands').count()).toBe(0)
    const first = form.cards[0]
    if (!first) throw new Error('No card')
    const alias = crypto.randomUUID()
    first.choice = 'arrangement'
    first.target = { kind: 'song', id: alias }
    first.sameChart = [alias]
    const again = remapEvidence(groups)[0]?.form
    if (again?.kind !== 'import') throw new Error('Missing remapped review')
    expect(again.cards[0]?.target).toEqual({ kind: 'song', id: again.cards[0]?.sameChart[0] })
    expect(JSON.stringify(again)).not.toContain(alias)
    first.target = { kind: 'card', index: 0 }
    expect(() => validateEvidence(groups)).toThrow()
    first.target = null
    expect(() =>
      validateEvidence([{ ...groups[0], form: { ...form, scan: 'Unrelated data' } }]),
    ).toThrow()
    await enter('import-card-text', 'Changed again')
    expect(await file.verify?.()).toBe(false)
    await enter('import-paste', 'X'.repeat(60001))
    await expect(backup.prepareBackup()).rejects.toThrow()
  })
  it('keeps one cue with its composed input, original entry and latest stored state after removal', async () => {
    const { pinia, source, backup } = await setup()
    const { tables, owner } = source
    const setlistId = crypto.randomUUID(),
      id = crypto.randomUUID(),
      arrangementId = crypto.randomUUID()
    const envelope = {
      libraryId: owner.libraryId,
      revision: 1,
      updatedAt: 1,
      localRev: 1,
      deletedAt: null,
    }
    const songId = crypto.randomUUID()
    await tables.songs.add({
      ...envelope,
      id: songId,
      title: 'Container',
      titleSort: 'container',
      language: null,
      isFavorite: 0,
      isDraft: 0,
      isArchived: 0,
    })
    await tables.arrangements.add({
      ...envelope,
      id: arrangementId,
      songId,
      name: 'Box',
      source: 'Input',
    })
    await tables.setlists.add({ ...envelope, id: setlistId, name: 'Local container' })
    await tables.setlistEntries.add({
      ...envelope,
      id,
      setlistId,
      position: 4,
      arrangementId,
      capoOverride: null,
      keyOverride: null,
      songTitle: 'Original',
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/setlists/:setlistId', name: 'setlist', component: SetlistDetailView }],
    })
    await router.push(`/setlists/${setlistId}`)
    const wrapper = mount(RouterView, {
      global: { plugins: [pinia, router], stubs: { RouterLink: { template: '<a><slot /></a>' } } },
      attachTo: document.body,
    })
    onTestFinished(() => {
      wrapper.unmount()
    })
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="entry-expand"]').exists()).toBe(true)
    })
    await wrapper.get('[data-testid="entry-expand"]').trigger('click')
    const input = wrapper.get('[data-testid="entry-notes-input"]')
    await input.trigger('compositionstart')
    await enter('entry-notes-input', '  Input ')
    await tables.setlistEntries.update(id, {
      notes: 'Peer',
      localRev: 2,
      position: 7,
      arrangementId: crypto.randomUUID(),
    })
    const capture = async () => {
      const file = await backup.prepareBackup()
      if (!file) throw new Error('Missing backup')
      const parsed = await parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
      const forms = parsed.recovery?.map((group) => group.form)
      expect(forms).toHaveLength(1)
      const form = forms?.[0]
      if (form?.kind !== 'entry-notes') throw new Error('No notes')
      expect(form.base.body).not.toHaveProperty('notes')
      expect(form.base.body.position).toBe(4)
      expect(form.stored.body).toMatchObject({ notes: 'Peer', position: 7 })
      expect(form.stored.version).not.toBe(form.base.version)
      expect(form.stored.body.setlistId).toBe(parsed.manifest.setlists[0]?.id)
      expect(form.base.body.setlistId).toBe(form.stored.body.setlistId)
      expect(form.base.body.arrangementId).not.toBe(form.stored.body.arrangementId)
      for (const raw of [id, setlistId, arrangementId, owner.libraryId])
        expect(JSON.stringify(form)).not.toContain(raw)
      return form
    }
    await vi.waitFor(async () => {
      expect(await capture()).toMatchObject({
        composition: { text: '', dirty: false },
        orphaned: false,
        entered: '  Input ',
      })
    })
    await input.trigger('compositionend')
    await tables.setlistEntries.delete(id)
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="orphan-notes"]').exists()).toBe(true)
    })
    expect(await capture()).toMatchObject({
      composition: null,
      conflict: true,
      orphaned: true,
      entered: '  Input ',
    })
    expect(await source.db.table('commands').count()).toBe(0)
  })
  it.each(['create', 'edit'] as const)(
    'preserves the opened %s form and entered fields without rebasing on later props',
    async (mode) => {
      const { pinia, backup, source, library } = await setup()
      const id = crypto.randomUUID()
      const dialog = mount(SetlistFormDialog, {
        props: {
          open: true,
          mode,
          ...(mode === 'edit'
            ? { setlistId: id, initialRevision: 123456, initialName: 'Prior', initialNotes: null }
            : {}),
        },
        global: { plugins: [pinia] },
        attachTo: document.body,
      })
      onTestFinished(() => {
        dialog.unmount()
      })
      await flushPromises()
      await enter('setlist-name-input', '  Entered ')
      await enter('setlist-notes-input', 'First\nSecond ')
      await dialog.setProps({
        initialName: 'Later',
        initialRevision: 123457,
        initialNotes: 'Latest',
      })
      const file = await backup.prepareBackup()
      if (!file) throw new Error('Missing file')
      expect(await file.verify?.()).toBe(true)
      const parsed = await parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
      const forms = parsed.recovery?.map((record) => record.form)
      expect(forms).toHaveLength(1)
      const form = forms?.[0]
      if (form?.kind !== 'setlist') throw new Error('Missing setlist form')
      expect(form.entered).toEqual({ name: '  Entered ', date: '', notes: 'First\nSecond ' })
      expect(form.original).toEqual(mode === 'edit' ? { name: 'Prior', notes: null } : { name: '' })
      expect(form.source).toEqual(
        mode === 'edit' ? { id: expect.any(String), version: expect.any(String) } : null,
      )
      for (const value of [
        id,
        source.owner.userId,
        source.owner.libraryId,
        source.owner.incarnation,
        'initialRevision',
        'Later',
      ])
        expect(JSON.stringify(forms)).not.toContain(value)
      await enter('setlist-name-input', 'Altered')
      await enter('setlist-name-input', '  Entered ')
      expect(await file.verify?.()).toBe(false)
      expect(await backup.onBackupHanded(file)).toBeNull()
      const unbind = registerDirtyForm(() => true)
      await expect(backup.prepareBackup()).rejects.toThrow()
      unbind()
      expect(await backup.prepareBackup()).not.toBeNull()
      const preparing = backup.prepareBackup()
      const changed = expect(preparing).rejects.toThrow()
      await enter('setlist-name-input', 'Different')
      await enter('setlist-name-input', '  Entered ')
      await changed
      expect(await source.tables.preferences.get('backup.lastExportedAt')).toBeUndefined()
      const before = library.session
      source.handle.suspend()
      source.handle.resume()
      expect(await source.handle.open()).toBe('open')
      expect(source.handle.db).not.toBe(source.db)
      expect(library.session).toBe(before)
      await expect(backup.prepareBackup()).rejects.toThrow()
      library.stop()
      const other = await freshReplica()
      library.connect(other.write.access)
      expect(library.session).not.toBeNull()
      await expect(backup.prepareBackup()).rejects.toThrow()
    },
  )
})
