import 'fake-indexeddb/auto'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import CapoPicker from '@/components/music/CapoPicker.vue'
import KeyPicker from '@/components/music/KeyPicker.vue'
import { t } from '@/copy/en'

import type { SnapshotItem } from '../../src/shared/api/snapshot'

import { chart, libraryApp, song, type LibraryApp } from './library-harness'

const SETLIST_1_ID = '70000000-0000-4000-8000-000000000001'

function setlist(i: number, name: string): SnapshotItem {
  return {
    type: 'setlist',
    id: `70000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 3000 + i,
    data: JSON.stringify({ name, date: '2026-12-20' }),
  }
}

function setlistEntry(
  i: number,
  setlistIndex: number,
  arrangementIndex: number,
  position: number,
  extra: Record<string, unknown> = {},
): SnapshotItem {
  return {
    type: 'setlistEntry',
    id: `80000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
    revision: 1,
    updatedAt: 4000 + i,
    data: JSON.stringify({
      setlistId: `70000000-0000-4000-8000-${setlistIndex.toString(16).padStart(12, '0')}`,
      arrangementId: `60000000-0000-4000-8000-${arrangementIndex.toString(16).padStart(12, '0')}`,
      position,
      keyOverride: null,
      capoOverride: null,
      ...extra,
    }),
  }
}

let app: LibraryApp | null = null

afterEach(() => {
  if (app) {
    app.close()
    app = null
  }
  document.body.innerHTML = ''
  delete document.documentElement.dataset.perfTheme
  delete document.documentElement.dataset.perfContrast
})

describe('ChartBuilder-inspired KeyPicker & CapoPicker components', () => {
  it('selects natural letters, toggles flats/sharps, and disables invalid half-step accidentals', async () => {
    const wrapper = mount(KeyPicker, {
      props: { modelValue: 'A', originalKey: 'A', testIdPrefix: 'kp' },
    })
    try {
      expect(wrapper.get('[data-testid="kp-letter-A"]').attributes('aria-pressed')).toBe('true')
      expect(wrapper.get('[data-testid="kp-flat"]').attributes('aria-pressed')).toBe('false')
      expect(wrapper.get('[data-testid="kp-sharp"]').attributes('aria-pressed')).toBe('false')

      // Tap flat on A -> Ab
      await wrapper.get('[data-testid="kp-flat"]').trigger('click')
      expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['Ab'])

      // Tap C -> C natural, flat disabled (no Cb), sharp enabled (-> Db)
      await wrapper.get('[data-testid="kp-letter-C"]').trigger('click')
      expect(wrapper.emitted('update:modelValue')?.[1]).toEqual(['C'])

      await wrapper.setProps({ modelValue: 'C' })
      expect((wrapper.get('[data-testid="kp-flat"]').element as HTMLButtonElement).disabled).toBe(
        true,
      )
      expect((wrapper.get('[data-testid="kp-sharp"]').element as HTMLButtonElement).disabled).toBe(
        false,
      )

      await wrapper.get('[data-testid="kp-sharp"]').trigger('click')
      expect(wrapper.emitted('update:modelValue')?.[2]).toEqual(['Db'])

      // Tapping active flat again on Db returns to D natural
      await wrapper.setProps({ modelValue: 'Db' })
      expect(wrapper.get('[data-testid="kp-letter-D"]').attributes('aria-pressed')).toBe('true')
      expect(wrapper.get('[data-testid="kp-flat"]').attributes('aria-pressed')).toBe('true')
      await wrapper.get('[data-testid="kp-flat"]').trigger('click')
      expect(wrapper.emitted('update:modelValue')?.[3]).toEqual(['D'])
    } finally {
      wrapper.unmount()
    }
  })

  it('displays CAGED guitar capo positions with figure keys underneath (Key A -> 2 G, 5 E, 7 D, 9 C)', async () => {
    const wrapper = mount(CapoPicker, {
      props: { modelValue: 0, soundingKey: 'A', instrument: 'guitar', testIdPrefix: 'cp' },
    })
    try {
      expect(wrapper.get('[data-testid="cp-fret-0"]').attributes('aria-pressed')).toBe('true')
      expect(wrapper.get('[data-testid="cp-shape-2"]').text()).toBe('(G)')
      expect(wrapper.get('[data-testid="cp-shape-5"]').text()).toBe('(E)')
      expect(wrapper.get('[data-testid="cp-shape-7"]').text()).toBe('(D)')
      expect(wrapper.get('[data-testid="cp-shape-9"]').text()).toBe('(C)')

      await wrapper.get('[data-testid="cp-fret-5"]').trigger('click')
      expect(wrapper.emitted('update:modelValue')).toEqual([[5]])
    } finally {
      wrapper.unmount()
    }
  })
})

describe('PerformanceView unified ChartBuilder-inspired Settings popover', () => {
  it('opens Chart tab from the clickable key badge, updates key/capo/arrangement live, and switches to Display tab', async () => {
    const arr1Source = [
      '{title: Forever Good}',
      '{key: A}',
      '{tempo: 64}',
      '{sov: Verse 1}',
      '[D]Grace and [F#m7]peace in [E]every [A]hour',
      '{eov}',
    ].join('\n')
    const arr2Source = [
      '{title: Forever Good}',
      '{key: G}',
      '{tempo: 68}',
      '{sov: Verse 1}',
      '[C]Acoustic [Em7]version in [D]simple [G]chords',
      '{eov}',
    ].join('\n')

    app = await libraryApp(
      [
        song(1, { title: 'Forever Good' }),
        chart(1, 1, arr1Source, 'Original Chart'),
        chart(2, 1, arr2Source, 'Acoustic Chart'),
        setlist(1, 'Sunday Morning'),
        setlistEntry(1, 1, 1, 0),
      ],
      `/perform/setlist/${SETLIST_1_ID}`,
      { shell: true },
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-key-summary"]').exists()).toBe(true)
    })

    // Header badge shows Key A and opens unified Settings straight to Chart tab
    const keyBadge = app.wrapper.get('[data-testid="perf-key-summary"]')
    expect(keyBadge.text()).toBe('A')
    await keyBadge.trigger('click')
    await app.settle()

    expect(document.body.querySelector('[data-testid="perf-settings-popover"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="perf-panel-chart"]')).not.toBeNull()
    expect(
      document.body.querySelector('[data-testid="perf-key-context"]')?.textContent.trim(),
    ).toBe('Original (A) · 64 BPM')

    // Smart capo strip shows (G), (E), (D), (C) for Key A
    expect(
      document.body.querySelector('[data-testid="perf-capo-shape-2"]')?.textContent.trim(),
    ).toBe('(G)')
    expect(
      document.body.querySelector('[data-testid="perf-capo-shape-5"]')?.textContent.trim(),
    ).toBe('(E)')

    // Tap Capo 2 -> header badge immediately shows A · Capo 2 (G) and chords show G shapes
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-capo-fret-2"]')?.click()
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-key-summary"]').text()).toBe('A · Capo 2 (G)')
    expect(document.body.querySelector('[data-testid="perf-shape-key"]')?.textContent.trim()).toBe(
      'Playing shapes in G',
    )

    // Tap G in KeyPicker -> transposes live to G and refreshes smart capo shapes (3 E, 5 D, 7 C)
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-key-letter-G"]')?.click()
    await app.settle()
    expect(
      document.body.querySelector('[data-testid="perf-sounding-key"]')?.textContent.trim(),
    ).toBe('G')
    expect(
      document.body.querySelector('[data-testid="perf-capo-shape-3"]')?.textContent.trim(),
    ).toBe('(E)')

    // Arrangement switcher lets you switch to Acoustic Chart right inside Performance Mode
    const arrSelect = document.body.querySelector<HTMLSelectElement>(
      '[data-testid="perf-arrangement-select"]',
    )
    expect(arrSelect).not.toBeNull()
    if (arrSelect) {
      arrSelect.value = arrSelect.options[1]?.value ?? ''
      arrSelect.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await app.settle()
    expect(app.wrapper.text()).toContain('Acoustic')

    // Switch to Display tab inside the same popover
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-tab-display"]')?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-panel-display"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="perf-layout-sheets"]')).not.toBeNull()

    // Done button closes popover
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-settings-done"]')?.click()
    await flushPromises()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-settings-popover"]')).toBeNull()
    expect(t('perform.settings')).toBe('Settings')
  })

  it('returns to enharmonically spelled original keys (e.g. Gb) cleanly and resets timing/sheet state on arrangement switch', async () => {
    const gbSource = [
      '{title: Enharmonic Song}',
      '{key: Gb}',
      '{tempo: 70}',
      '{sov: Verse 1}',
      '[Gb]Grace [Db]and [Ebm]peace',
      '{eov}',
    ].join('\n')
    const keylessSource = [
      '{title: Enharmonic Song}',
      '{tempo: 88}',
      '{sov: Verse 1}',
      '[G]Keyless [C]acoustic [D]arrangement',
      '{eov}',
    ].join('\n')

    app = await libraryApp(
      [
        song(1, { title: 'Enharmonic Song' }),
        chart(1, 1, gbSource, 'Piano Gb'),
        chart(2, 1, keylessSource, 'Keyless Acoustic'),
        setlist(1, 'Evening Service'),
        setlistEntry(1, 1, 1, 0),
      ],
      `/perform/setlist/${SETLIST_1_ID}`,
      { shell: true },
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-key-summary"]').exists()).toBe(true)
    })

    // Nudge BPM in StagePulseStrip, then switch away from Gb to A and back to Gb via G + flat
    await app.wrapper.get('[data-testid="perf-timing-trigger"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-bpm-+5"]')?.click()
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-timing-trigger"]').text()).toContain('75')

    await app.wrapper.get('[data-testid="perf-key-summary"]').trigger('click')
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-key-letter-A"]')?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-reset-key"]')).not.toBeNull()

    // Tap G then flat -> matches original Gb by pitch+mode, restoring original Gb without fake override
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-key-letter-G"]')?.click()
    await app.settle()
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-key-flat"]')?.click()
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-key-summary"]').text()).toBe('Gb')
    expect(document.body.querySelector('[data-testid="perf-reset-key"]')).toBeNull()

    // Switch to the keyless arrangement in Setlist Mode -> BPM resets to 88 (no stale 75 BPM)
    const arrSelect = document.body.querySelector<HTMLSelectElement>(
      '[data-testid="perf-arrangement-select"]',
    )
    expect(arrSelect).not.toBeNull()
    if (arrSelect) {
      arrSelect.value = arrSelect.options[1]?.value ?? ''
      arrSelect.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await app.settle()
    expect(app.wrapper.get('[data-testid="perf-timing-trigger"]').text()).toContain('88')
    expect(document.body.querySelector('[data-testid="perf-apply-setlist"]')).not.toBeNull()

    // Transposing a keyless arrangement hides Save to This Setlist Entry (cannot persist nameless shift)
    document.body.querySelector<HTMLButtonElement>('[data-testid="perf-transpose-up"]')?.click()
    await app.settle()
    expect(document.body.querySelector('[data-testid="perf-apply-setlist"]')).toBeNull()
  })
})
