import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import AppShell from '@/layouts/AppShell.vue'
import SetlistEntryRow from '@/components/setlists/SetlistEntryRow.vue'
import { format, t } from '@/copy/en'
import type { ResolvedSetlistEntry } from '@/db/library/live'
import { hasDirtyForms } from '@/editor/unsaved'
import { formatAppVersion } from '@/lib/version'
import { createEntryNotes } from '@/setlists/entry-notes'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import SettingsView from '@/views/SettingsView.vue'

import { mountWithApp, type Mounted } from './mount'

let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
  document.body.innerHTML = ''
})

describe('AppShell Update Ready & Performance chrome suppression (PERF-01, PERF-08)', () => {
  it('shows Update Ready banner outside performance mode and hides chrome & banner on /perform/*', async () => {
    mounted = await mountWithApp(AppShell, '/library', (store) => {
      store.updateReady = true
      store.waitingBuildId = '20260101000001-bbbbbbbb'
    })
    const { wrapper, router, services } = mounted
    expect(wrapper.find('[data-testid="sidebar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="update-ready-banner"]').text()).toContain(t('update.ready'))

    // Clicking Refresh invokes applyUpdate; blocked response surfaces calm copy
    services.applyUpdate = () => Promise.resolve({ kind: 'unsaved' })
    await wrapper.get('[data-testid="update-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="update-blocked"]').text()).toBe(t('update.blocked.unsaved'))

    // Entering Performance Mode hides sidebar, tab bar, and Update Ready banner
    await router.push('/perform/song/50000001-0000-4000-8000-000000000001')
    await flushPromises()
    expect(wrapper.find('[data-testid="sidebar"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tab-bar"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="update-ready-banner"]').exists()).toBe(false)

    // Returning to /library brings the banner back; Later dismisses for that build
    await router.push('/library')
    await flushPromises()
    expect(wrapper.find('[data-testid="update-ready-banner"]').exists()).toBe(true)
    await wrapper.get('[data-testid="update-later"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="update-ready-banner"]').exists()).toBe(false)
  })
})

describe('SettingsView Preferences & SemVer visibility (MUS-07)', () => {
  it('shows Instrument toggle when a songbook session is open, plus semantic version and build ID', async () => {
    mounted = await mountWithApp(SettingsView, '/settings', (store) => {
      store.database = 'open'
      store.library = 'complete'
      useAccountStore().profile = {
        userId: 'u1',
        email: 'alice@example.test',
        libraryId: 'lib1',
      }
      useLibraryStore().session = { userId: 'u1', libraryId: 'lib1' }
    })
    const { wrapper } = mounted
    expect(wrapper.find('[data-testid="settings-preferences"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-instrument-guitar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="settings-instrument-piano"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="app-version"]').text()).toBe(
      formatAppVersion(__APP_VERSION__, __GIT_SHA__, __DEPLOY_CHANNEL__),
    )
    expect(wrapper.get('[data-testid="app-build"]').text()).toBe(__BUILD_ID__)
  })
})

describe('SetlistEntryRow SET-04 & MUS-07 capo gating', () => {
  const baseEntry: ResolvedSetlistEntry = {
    entry: {
      id: 'e1',
      libraryId: 'l1',
      revision: 1,
      updatedAt: 1,
      deletedAt: null,
      setlistId: 'sl1',
      position: 0,
      arrangementId: 'a1',
      keyOverride: 'A',
      capoOverride: 2,
      notes: 'Intro softly',
      arrangementName: 'Acoustic',
      songTitle: 'Grace',
    },
    status: 'missing',
    arrangement: null,
    song: null,
    siblings: [],
  }

  it('renders COPY.md missing-arrangement notice with explicit resolution actions', async () => {
    const wrapper = mount(SetlistEntryRow, {
      props: {
        item: baseEntry,
        cue: createEntryNotes({ rev: 1, notes: null }, () => Promise.resolve({ kind: 'failed' })),
        index: 0,
        total: 1,
        setlistId: 'sl1',
        showCapo: true,
      },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    })
    expect(wrapper.get('[data-testid="entry-missing-notice"]').text()).toContain(
      format('setlist.missingArrangement', { name: 'Acoustic' }),
    )
    expect(wrapper.find('[data-testid="entry-pick-another"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="entry-perform"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="entry-remove"]').exists()).toBe(false)
    await wrapper.get('[data-testid="entry-actions"]').trigger('click')
    expect(wrapper.findAll('[data-testid="entry-remove"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="entry-move-up"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="entry-move-down"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('#65 retains an imported override in Edit but shows only the effective key', async () => {
    const item: ResolvedSetlistEntry = {
      ...baseEntry,
      status: 'archived',
      entry: { ...baseEntry.entry, songTitle: 'Inspection', keyOverride: 'Em', notes: null },
      arrangement: {
        id: 'a1',
        songId: 's1',
        libraryId: 'l1',
        name: 'Copy',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
        source: '{key: G}',
      },
    }
    const cue = createEntryNotes({ rev: 0, notes: null }, () => Promise.resolve({ kind: 'failed' }))
    const wrapper = mount(SetlistEntryRow, {
      props: { item, cue, index: 0, total: 2, setlistId: 'sl1', showCapo: false },
    })
    try {
      expect(wrapper.get('[data-testid="entry-key-badge"]').text()).toBe('E')
      await wrapper.get('[data-testid="entry-expand"]').trigger('click')
      expect(wrapper.get('[data-testid="entry-key-letter-E"]').attributes('aria-pressed')).toBe(
        'true',
      )
      expect(wrapper.get('[data-testid="entry-key-letter-E"]').text()).toBe('Em')
      if (!item.arrangement) throw new Error('missing test arrangement')
      await wrapper.setProps({
        item: {
          ...item,
          entry: { ...item.entry, keyOverride: 'C#' },
          arrangement: { ...item.arrangement, source: 'Inspection' },
        },
      })
      expect(wrapper.find('[data-testid="entry-key-badge"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="entry-key-letter-C"]').attributes('aria-pressed')).toBe(
        'true',
      )
      expect(wrapper.get('[data-testid="entry-key-sharp"]').attributes('aria-pressed')).toBe('true')
      expect(wrapper.find('[data-testid="entry-archived-notice"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="entry-remove"]').exists()).toBe(false)
      expect(wrapper.emitted('updateEntry')).toBeUndefined()
    } finally {
      wrapper.unmount()
      cue.dispose()
    }
  })

  it('#65 waits for the rendered version even after the cue save completes', async () => {
    const entry = { ...baseEntry.entry, localRev: 1, notes: null, songTitle: 'Inspection' }
    const cue = createEntryNotes({ rev: 1, notes: null }, (_base, text) =>
      Promise.resolve({ kind: 'ok', value: { version: { rev: 2, notes: text }, writtenFrom: 1 } }),
    )
    const wrapper = mount(SetlistEntryRow, {
      props: {
        item: { ...baseEntry, entry },
        cue,
        index: 0,
        total: 2,
        setlistId: 'sl1',
        showCapo: false,
      },
    })
    try {
      await wrapper.get('[data-testid="entry-actions"]').trigger('click')
      const remove = wrapper.get<HTMLButtonElement>('[data-testid="entry-remove"]')
      expect(remove.element.disabled).toBe(false)
      cue.edit('New location')
      await cue.flush()
      await flushPromises()
      expect(cue.state.dirty).toBe(false)
      expect(remove.element.disabled).toBe(true)
      await wrapper.setProps({ item: { ...baseEntry, entry: { ...entry, localRev: 2 } } })
      expect(remove.element.disabled).toBe(true)
      await wrapper.setProps({
        index: 1,
        item: { ...baseEntry, entry: { ...entry, localRev: 2, notes: 'New location' } },
      })
      expect(remove.element.disabled).toBe(false)
      expect(remove.attributes('aria-label')).toBe(
        format('setlist.entry.control', {
          action: t('setlist.entry.remove'),
          title: 'Inspection',
          n: 2,
        }),
      )
    } finally {
      wrapper.unmount()
      cue.dispose()
    }
  })

  it('protects the composition-start version against updates before the IME commits input', async () => {
    const save = vi.fn(() => Promise.resolve({ kind: 'failed' } as const))
    const cue = createEntryNotes({ rev: 1, notes: 'Original' }, save)
    const wrapper = mount(SetlistEntryRow, {
      props: {
        item: { ...baseEntry, status: 'ok' },
        cue,
        index: 0,
        total: 1,
        setlistId: 'sl1',
        showCapo: false,
      },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    })
    try {
      await wrapper.get('[data-testid="entry-expand"]').trigger('click')
      const input = wrapper.get<HTMLTextAreaElement>('[data-testid="entry-notes-input"]')
      await input.trigger('compositionstart')
      input.element.value = 'Local draft'
      await input.trigger('input')
      cue.observe({ rev: 2, notes: 'Other tab' })
      await cue.flush()
      expect(save).not.toHaveBeenCalled()
      await input.trigger('compositionend')
      await flushPromises()
      await cue.flush()
      expect(save).not.toHaveBeenCalled()
      expect(input.element.value).toBe('Local draft')
      expect(wrapper.get('[data-testid="entry-notes-conflict"]').text()).toContain('Other tab')
      expect(hasDirtyForms()).toBe(true)
    } finally {
      wrapper.unmount()
      cue.dispose()
    }
  })

  it('shows capo control on guitar and hides it on piano (MUS-07)', async () => {
    const okEntry: ResolvedSetlistEntry = {
      ...baseEntry,
      status: 'ok',
      arrangement: {
        id: 'a1',
        libraryId: 'l1',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
        songId: 's1',
        name: 'Acoustic',
        source: '{title: Grace}\n{key: G}\n[G]Grace',
      },
      song: {
        id: 's1',
        libraryId: 'l1',
        revision: 1,
        updatedAt: 1,
        deletedAt: null,
        title: 'Grace',
        titleSort: 'grace',
        language: 'en',
        isFavorite: 0,
        isDraft: 0,
        isArchived: 0,
      },
      siblings: [],
    }

    const cue = createEntryNotes({ rev: 1, notes: null }, () => Promise.resolve({ kind: 'failed' }))
    const guitarRow = mount(SetlistEntryRow, {
      props: { item: okEntry, cue, index: 0, total: 1, setlistId: 'sl1', showCapo: true },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    })
    await guitarRow.get('[data-testid="entry-expand"]').trigger('click')
    expect(guitarRow.find('[data-testid="entry-capo-field"]').exists()).toBe(true)
    expect(guitarRow.get('[data-testid="entry-capo-shape-2"]').text()).toBe('(G)')
    expect(guitarRow.get('[data-testid="entry-capo-badge"]').text()).toBe('Capo 2 (G)')
    expect(guitarRow.get('[data-testid="entry-override-note"]').text()).toBe(
      t('setlist.overrideNote'),
    )
    expect(hasDirtyForms()).toBe(false)
    await guitarRow.get('[data-testid="entry-notes-input"]').setValue('Unsaved rehearsal note')
    expect(hasDirtyForms()).toBe(true)
    await guitarRow.get('[data-testid="entry-expand"]').trigger('click')
    await cue.flush()
    await guitarRow.setProps({ item: baseEntry })
    expect(guitarRow.get('[data-testid="entry-notes-status"]').text()).toBe(
      t('setlist.notes.failed'),
    )
    await guitarRow.get('[data-testid="entry-actions"]').trigger('click')
    expect(guitarRow.get('[data-testid="entry-remove"]').attributes('disabled')).toBeDefined()
    await guitarRow.get('[data-testid="entry-expand"]').trigger('click')
    expect(
      guitarRow.get<HTMLTextAreaElement>('[data-testid="entry-notes-input"]').element.value,
    ).toBe('Unsaved rehearsal note')
    expect(guitarRow.get('[data-testid="entry-save-notes"]').text()).toBe(t('action.tryAgain'))
    guitarRow.unmount()
    cue.dispose()
    expect(hasDirtyForms()).toBe(false)

    const pianoRow = mount(SetlistEntryRow, {
      props: {
        item: okEntry,
        cue: createEntryNotes({ rev: 1, notes: null }, () => Promise.resolve({ kind: 'failed' })),
        index: 0,
        total: 1,
        setlistId: 'sl1',
        showCapo: false,
      },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    })
    await pianoRow.get('[data-testid="entry-expand"]').trigger('click')
    expect(pianoRow.find('[data-testid="entry-capo-field"]').exists()).toBe(false)
    pianoRow.unmount()
  })
})
