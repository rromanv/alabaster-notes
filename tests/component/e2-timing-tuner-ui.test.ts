import 'fake-indexeddb/auto'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import TunerDialog from '@/components/performance/TunerDialog.vue'
import { format, t } from '@/copy/en'
import { readPreference } from '@/db/library/preferences'
import type {
  TunerAnalyserLike,
  TunerAudioContextLike,
  TunerMediaStreamLike,
  TunerTrackLike,
} from '@/performance/tuner-controller'
import type { TunerPresetId } from '@/performance/tuner-presets'
import ToolsView from '@/views/ToolsView.vue'

import type { SnapshotItem } from '../../src/shared/api/snapshot'

import { chart, libraryApp, song, songId, type LibraryApp } from './library-harness'

let app: LibraryApp | undefined

afterEach(() => {
  if (app !== undefined) {
    app.close()
    app = undefined
  }
  document.body.innerHTML = ''
  delete document.documentElement.dataset.perfTheme
  delete document.documentElement.dataset.perfContrast
  window.history.replaceState(null, '', '/')
})

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`missing ${label}`)
  return value
}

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
    }),
  }
}

const SETLIST_1_ID = '70000000-0000-4000-8000-000000000001'

function synthSine(freqHz: number, sampleRate = 48_000, length = 4096): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer(length * Float32Array.BYTES_PER_ELEMENT))
  for (let i = 0; i < length; i++) {
    const tSec = i / sampleRate
    out[i] =
      0.35 *
      (Math.sin(2 * Math.PI * freqHz * tSec) + 0.5 * Math.sin(2 * Math.PI * freqHz * 2 * tSec))
  }
  return out
}

describe('Slice E2: Performance Mode Stage Timing Strip & Tuner Integration', () => {
  it('reads {tempo}/{time}, runs visual pulse & 1-bar count-in, handles silent fallback, protects popover Arrow keys, resets on song change, and pauses when opening Tuner', async () => {
    const song1Source = '{title: Song One}\n{key: G}\n{tempo: 76}\n{time: 4/4}\n[G]Grace\n'
    const song2Source = '{title: Song Two}\n{key: D}\n{tempo: 66}\n{time: 6/8}\n[D]Peace\n'

    app = await libraryApp(
      [
        song(1, { title: 'Song One' }),
        chart(1, 1, song1Source),
        song(2, { title: 'Song Two' }),
        chart(2, 2, song2Source),
        setlist(1, 'Sunday Morning'),
        setlistEntry(1, 1, 1, 0),
        setlistEntry(2, 1, 2, 1),
      ],
      `/perform/setlist/${SETLIST_1_ID}`,
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="perf-timing-strip"]').exists()).toBe(true)
    })

    // Reads {tempo: 76} and {time: 4/4} from Song One
    expect(app.wrapper.get('[data-testid="perf-timing-trigger"]').text()).toBe(
      format('perform.timing.tempoMeter', { bpm: 76, meter: '4/4' }),
    )
    expect(app.wrapper.findAll('[data-testid="perf-beat-pip"]')).toHaveLength(4)

    // 1-bar count-in starts immediately and displays Count-in badge
    await app.wrapper.get('[data-testid="perf-count-in"]').trigger('click')
    await nextTick()
    expect(app.wrapper.get('[data-testid="perf-pulse-toggle"]').attributes('aria-pressed')).toBe(
      'true',
    )
    expect(app.wrapper.get('[data-testid="perf-count-in-badge"]').text()).toBe(
      format('perform.timing.countInProgress', { beat: 1, total: 4 }),
    )

    // Toggling audible click ON in jsdom (no AudioContext) shows calm silent-fallback notice while pulse stays running
    await app.wrapper.get('[data-testid="perf-click-toggle"]').trigger('click')
    await nextTick()
    expect(app.wrapper.find('[data-testid="perf-audio-fallback"]').exists()).toBe(true)
    expect(app.wrapper.get('[data-testid="perf-audio-fallback"]').text()).toContain(
      t('perform.timing.audioUnavailable'),
    )
    expect(app.wrapper.get('[data-testid="perf-pulse-toggle"]').attributes('aria-pressed')).toBe(
      'true',
    )

    // Open Timing popover, bump BPM (+5 -> 81) and pick 6/8
    await app.wrapper.get('[data-testid="perf-timing-trigger"]').trigger('click')
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="perf-timing-popover"]')).not.toBeNull()
    })
    must(document.querySelector<HTMLButtonElement>('[data-testid="perf-bpm-+5"]')).click()
    must(document.querySelector<HTMLButtonElement>('[data-testid="perf-meter-6-8"]')).click()
    await nextTick()

    expect(app.wrapper.get('[data-testid="perf-timing-trigger"]').text()).toBe(
      format('perform.timing.tempoMeter', { bpm: 81, meter: '6/8' }),
    )
    expect(app.wrapper.findAll('[data-testid="perf-beat-pip"]')).toHaveLength(6)
    expect(document.querySelector('[data-testid="perf-timing-source"]')?.textContent).toBe(
      t('perform.timing.sourceSession'),
    )

    // ArrowRight inside [data-timing-popover] MUST NOT trigger nextSong pedal
    const meterBtn = must(
      document.querySelector<HTMLButtonElement>('[data-testid="perf-meter-6-8"]'),
    )
    meterBtn.focus()
    meterBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await nextTick()
    expect(app.wrapper.get('[data-testid="perf-title"]').text()).toBe('Song One')

    // Opening Tuner stops the running metronome, closes the timing popover, and blocks pedals
    await app.wrapper.get('[data-testid="perf-open-tuner"]').trigger('click')
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-dialog"]')).not.toBeNull()
    })
    expect(app.wrapper.get('[data-testid="perf-pulse-toggle"]').attributes('aria-pressed')).toBe(
      'false',
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await nextTick()
    expect(app.wrapper.get('[data-testid="perf-title"]').text()).toBe('Song One')

    // Close Tuner, re-open timing popover, then fire outside-focus ArrowRight pedal -> switches to Song Two & resets timing
    must(document.querySelector<HTMLButtonElement>('[data-testid="tuner-close"]')).click()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-dialog"]')).toBeNull()
    })
    await app.wrapper.get('[data-testid="perf-timing-trigger"]').trigger('click')
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="perf-timing-popover"]')).not.toBeNull()
    })
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await vi.waitFor(() => {
      expect(app?.wrapper.get('[data-testid="perf-title"]').text()).toBe('Song Two')
    })
    expect(document.querySelector('[data-testid="perf-timing-popover"]')).toBeNull()
    expect(app.wrapper.get('[data-testid="perf-timing-trigger"]').text()).toBe(
      format('perform.timing.tempoMeter', { bpm: 66, meter: '6/8' }),
    )

    // Canonical Song One chart source remains completely untouched in Dexie
    const { handle } = await app.enrolled.connection()
    const stored = await must(handle.db)
      .table('arrangements')
      .get('60000000-0000-4000-8000-000000000001')
    expect((stored as { source?: string } | undefined)?.source).toBe(song1Source)
  })
})

describe('Slice E2: Offline Tuner Dialog & Song View Integration', () => {
  it('renders live synthetic pitch, switches presets, locks/unlocks strings, shows denied guidance, and releases mic tracks on close', async () => {
    let activeWave = synthSine(82.407) // Guitar E2
    const stopTrack = vi.fn()
    const closeCtx = vi.fn(() => Promise.resolve())
    let rafCallbacks: FrameRequestCallback[] = []
    let fakeNow = 0

    const track: TunerTrackLike = { stop: stopTrack }
    const stream: TunerMediaStreamLike = { getTracks: () => [track] }
    const analyser: TunerAnalyserLike = {
      fftSize: 2048,
      smoothingTimeConstant: 0.8,
      getFloatTimeDomainData: (target) => {
        target.set(activeWave.subarray(0, target.length))
      },
    }
    const ctx: TunerAudioContextLike = {
      state: 'running',
      sampleRate: 48_000,
      resume: () => Promise.resolve(),
      close: closeCtx,
      createMediaStreamSource: () => ({ connect: () => undefined }),
      createAnalyser: () => analyser,
    }

    let currentPreset: TunerPresetId = 'guitar'
    const wrapper = mount(TunerDialog, {
      attachTo: document.body,
      props: {
        open: true,
        preset: currentPreset,
        'onUpdate:preset': (next: TunerPresetId) => {
          currentPreset = next
          void wrapper.setProps({ preset: next })
        },
        controllerOptions: {
          getUserMedia: () => Promise.resolve(stream),
          createAudioContext: () => ctx,
          audioSessionHost: null,
          nowMs: () => fakeNow,
          requestFrame: (cb) => {
            rafCallbacks.push(cb)
            return rafCallbacks.length
          },
          cancelFrame: () => {
            rafCallbacks = []
          },
          doc: null,
          win: null,
          smootherWindowSize: 1,
        },
      },
    })

    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-dialog"]')).not.toBeNull()
    })

    // Start tuner & pump one frame -> detects Guitar E2 in tune
    must(document.querySelector<HTMLButtonElement>('[data-testid="tuner-toggle"]')).click()
    await vi.waitFor(() => {
      expect(rafCallbacks.length).toBeGreaterThan(0)
    })
    fakeNow += 60
    const cb1 = rafCallbacks.shift()
    cb1?.(fakeNow)
    await nextTick()

    expect(document.querySelector('[data-testid="tuner-note"]')?.textContent.trim()).toBe('E2')
    expect(document.querySelector('[data-testid="tuner-direction"]')?.textContent.trim()).toBe(
      t('tuner.inTune'),
    )
    expect(document.querySelector('[data-testid="tuner-needle"]')).not.toBeNull()

    // Lock onto A2 while still playing E2 -> guides user to tune up
    const a2Btn = must(
      document.querySelector<HTMLButtonElement>(
        '[data-testid="tuner-string-btn"][data-string-id="A2"]',
      ),
    )
    a2Btn.click()
    await nextTick()
    expect(a2Btn.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[data-testid="tuner-direction"]')?.textContent.trim()).toBe(
      t('tuner.tuneUp'),
    )

    // Switch to Chromatic preset and feed sharp A4 (+18 cents)
    must(
      document.querySelector<HTMLButtonElement>('[data-testid="tuner-preset-chromatic"]'),
    ).click()
    await nextTick()
    expect(document.querySelector('[data-testid="tuner-strings"]')).toBeNull()
    activeWave = synthSine(440 * 2 ** (18 / 1200))
    fakeNow += 60
    const cb2 = rafCallbacks.shift()
    cb2?.(fakeNow)
    await nextTick()
    expect(document.querySelector('[data-testid="tuner-note"]')?.textContent.trim()).toBe('A4')
    expect(document.querySelector('[data-testid="tuner-direction"]')?.textContent.trim()).toBe(
      t('tuner.tuneDown'),
    )

    // Closing dialog releases microphone track and closes AudioContext immediately
    await wrapper.setProps({ open: false })
    await nextTick()
    expect(stopTrack).toHaveBeenCalledTimes(1)
    expect(closeCtx).toHaveBeenCalledTimes(1)
    wrapper.unmount()

    // Permission-denied guidance test
    const deniedWrapper = mount(TunerDialog, {
      attachTo: document.body,
      props: {
        open: true,
        preset: 'chromatic',
        controllerOptions: {
          getUserMedia: () =>
            Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })),
          createAudioContext: () => ctx,
          audioSessionHost: null,
          doc: null,
          win: null,
        },
      },
    })
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-toggle"]')).not.toBeNull()
    })
    must(document.querySelector<HTMLButtonElement>('[data-testid="tuner-toggle"]')).click()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-status-alert"]')?.textContent).toContain(
        t('tuner.error.denied'),
      )
    })
    deniedWrapper.unmount()
  })

  it('opens Tuner from SongView overflow menu, persists perf.tunerPreset, and returns focus on close', async () => {
    app = await libraryApp(
      [song(1, { title: 'Amazing Grace' }), chart(1, 1, '{title: Amazing Grace}\n[G]Amazing')],
      `/songs/${songId(1)}`,
    )

    await vi.waitFor(() => {
      expect(app?.wrapper.find('[data-testid="song-more"]').exists()).toBe(true)
    })

    const moreBtn = app.wrapper.get('[data-testid="song-more"]').element as HTMLButtonElement
    await app.wrapper.get('[data-testid="song-more"]').trigger('click')
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="song-open-tuner"]')).not.toBeNull()
    })
    must(document.querySelector<HTMLElement>('[data-testid="song-open-tuner"]')).click()

    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-dialog"]')).not.toBeNull()
    })

    must(document.querySelector<HTMLButtonElement>('[data-testid="tuner-preset-violin"]')).click()
    const { handle } = await app.enrolled.connection()
    await vi.waitFor(async () => {
      const saved = await readPreference(
        must(handle.db),
        must(app).enrolled.session.libraryId,
        'perf.tunerPreset',
      )
      expect(saved).toBe('violin')
    })

    must(document.querySelector<HTMLButtonElement>('[data-testid="tuner-close"]')).click()
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tuner-dialog"]')).toBeNull()
    })
    expect(document.activeElement).toBe(moreBtn)
  })

  it('runs standalone Metronome and Tuner in ToolsView and stops audio/mic when switching segments', async () => {
    const activeWave = synthSine(440)
    const stopTrack = vi.fn()
    const closeCtx = vi.fn(() => Promise.resolve())
    const rafCallbacks: FrameRequestCallback[] = []
    let fakeNow = 0

    const track: TunerTrackLike = { stop: stopTrack }
    const stream: TunerMediaStreamLike = { getTracks: () => [track] }
    const analyser: TunerAnalyserLike = {
      fftSize: 4096,
      smoothingTimeConstant: 0,
      getFloatTimeDomainData: (target) => {
        target.set(activeWave.subarray(0, target.length))
      },
      disconnect: vi.fn(),
    }
    const ctx: TunerAudioContextLike = {
      state: 'running',
      sampleRate: 48_000,
      resume: () => Promise.resolve(),
      close: closeCtx,
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createAnalyser: () => analyser,
    }

    const wrapper = mount(ToolsView, {
      attachTo: document.body,
      global: { plugins: [createPinia()] },
      props: {
        metronomeOptions: {
          createAudioContext: () => null,
          audioSessionHost: null,
          doc: null,
          win: null,
        },
        tunerControllerOptions: {
          getUserMedia: () => Promise.resolve(stream),
          createAudioContext: () => ctx,
          audioSessionHost: null,
          nowMs: () => fakeNow,
          requestFrame: (cb) => {
            rafCallbacks.push(cb)
            return rafCallbacks.length
          },
          cancelFrame: () => undefined,
          doc: null,
          win: null,
        },
      },
    })

    // Defaults to Metronome at 80 BPM 4/4, click OFF
    expect(wrapper.get('[data-testid="tools-metro-bpm"]').text()).toBe('80')
    expect(wrapper.findAll('[data-testid="tools-beat-pip"]')).toHaveLength(4)
    expect(wrapper.get('[data-testid="tools-metro-click"]').attributes('aria-pressed')).toBe(
      'false',
    )

    // Adjust BPM (+5, -1 => 84), select 6/8 (6 pips), start 1-bar count-in
    await wrapper.get('[data-testid="tools-bpm-plus-5"]').trigger('click')
    await wrapper.get('[data-testid="tools-bpm-minus-1"]').trigger('click')
    expect(wrapper.get('[data-testid="tools-metro-bpm"]').text()).toBe('84')
    await wrapper.get('[data-testid="tools-meter-6-8"]').trigger('click')
    expect(wrapper.findAll('[data-testid="tools-beat-pip"]')).toHaveLength(6)
    await wrapper.get('[data-testid="tools-metro-count-in"]').trigger('click')
    expect(wrapper.get('[data-testid="tools-count-in-badge"]').text()).toBe(
      format('perform.timing.countInProgress', { beat: 1, total: 6 }),
    )
    expect(wrapper.get('[data-testid="tools-metro-toggle"]').attributes('aria-pressed')).toBe(
      'true',
    )

    // Switch to Tuner -> metronome stops immediately, tuner detects A4 in tune
    await wrapper.get('[data-testid="tools-tab-tuner"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="tools-metro-toggle"]').attributes('aria-pressed')).toBe(
      'false',
    )

    await wrapper.get('[data-testid="tuner-toggle"]').trigger('click')
    await vi.waitFor(() => {
      expect(rafCallbacks.length).toBeGreaterThan(0)
    })
    fakeNow += 60
    rafCallbacks.shift()?.(fakeNow)
    await nextTick()
    expect(wrapper.get('[data-testid="tuner-note"]').text()).toBe('A4')
    expect(wrapper.get('[data-testid="tuner-direction"]').text()).toBe(t('tuner.inTune'))

    // Switch back to Metronome -> mic track stopped cleanly, reset restores 80 BPM 4/4
    await wrapper.get('[data-testid="tools-tab-metronome"]').trigger('click')
    await nextTick()
    expect(stopTrack).toHaveBeenCalledTimes(1)
    expect(closeCtx).toHaveBeenCalledTimes(1)
    await wrapper.get('[data-testid="tools-metro-reset"]').trigger('click')
    expect(wrapper.get('[data-testid="tools-metro-bpm"]').text()).toBe('80')
    expect(wrapper.findAll('[data-testid="tools-beat-pip"]')).toHaveLength(4)

    wrapper.unmount()
  })
})
