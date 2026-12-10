import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  checkForUpdate,
  enrollAlice,
  launch,
  newProfile,
  openSettings,
  readDatabase,
  removeProfile,
  waitForShell,
  workerStates,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A, BUILD_B } from './support/builds.ts'
import { StaticServer } from './support/static-server.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'
const ALICE_SONG_1 = '50000001-0000-4000-8000-000000000001'
const ALICE_ARR_1 = '60000001-0000-4000-8000-000000000001'

test.describe('Slice C1: offline setlists & performance mode', () => {
  let dev: WranglerDev
  let proxy: AccessProxy
  let profile: string
  let session: AppSession | undefined

  test.beforeAll(async () => {
    dev = await startWranglerDev({
      name: 'c1-setlists-perf',
      env: 'production',
      assets: BUILD_A.dir,
      vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
      seeds: ['tests/fixtures/d1/seed-content.sql'],
    })
    proxy = await AccessProxy.start(dev.origin)
  })

  test.afterAll(async () => {
    await proxy.stop()
    await dev.stop()
  })

  test.beforeEach(async () => {
    proxy.mode = signedIn('alice')
    proxy.overrides = []
    proxy.faults = []
    profile = await newProfile()
  })

  test.afterEach(async () => {
    await session?.close()
    session = undefined
    await removeProfile(profile)
  })

  test('1. offline setlist CRUD, duplicate song overrides, reorder, SET-04 resolution, and SET-05 ZIP round-trip', async () => {
    // Enroll online, then switch completely offline
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    const originalArrRecord = await readDatabase(
      session.page,
      `alabaster-library-${ALICE_LIBRARY}`,
      { store: 'arrangements', key: ALICE_ARR_1 },
    )
    const originalSource = (originalArrRecord?.record as { source?: string } | undefined)?.source
    expect(originalSource).toBeTruthy()
    await session.close()

    session = await launch(profile, { offline: true })
    const { page } = session
    await page.goto(`${proxy.origin}/setlists`)
    await expect(page.getByTestId('setlist-count')).toHaveText(
      format('setlists.count.other', { count: 3 }),
    )

    // Verify seeded SET-04 missing arrangement displays COPY.md notice without silent deletion
    await page.getByTestId('setlist-row').last().locator('a').first().click()
    await expect(page.getByTestId('entry-missing-notice')).toBeVisible()
    await expect(page.getByTestId('entry-pick-another')).toBeVisible()

    // Create a new setlist offline with date & notes
    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('Sunday Morning')
    await page.getByTestId('setlist-date-input').fill('2026-12-20')
    await page.getByTestId('setlist-notes-input').fill('Keep transitions calm')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sunday Morning')
    await expect(page.getByTestId('setlist-date')).toHaveText('2026-12-20')
    await expect(page.getByTestId('setlist-notes')).toContainText('Keep transitions calm')

    // Add the SAME song twice (SET-02) with independent key/capo/notes overrides (SET-03)
    await page.getByTestId('add-song-to-setlist').click()
    await expect(page.getByTestId('song-picker-row').first()).toBeVisible()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)

    const firstRow = page.getByTestId('setlist-entry-row').nth(0)
    await firstRow.getByTestId('entry-expand').click()
    await firstRow.getByTestId('entry-key-select').selectOption('A')
    await firstRow.getByTestId('entry-capo-select').selectOption('2')
    await expect(firstRow.getByTestId('entry-override-note')).toHaveText(t('setlist.overrideNote'))
    await firstRow.getByTestId('entry-notes-input').fill('Acoustic opener')
    await firstRow.getByTestId('entry-save-notes').click()

    // Reorder entries using touch-accessible Move Down button
    await firstRow.getByTestId('entry-move-down').click()
    await expect(
      page.getByTestId('setlist-entry-row').nth(1).getByTestId('entry-key-badge'),
    ).toHaveText('A')

    // Canonical arrangement stays completely untouched
    const afterOverrideArr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    expect((afterOverrideArr?.record as { source?: string } | undefined)?.source).toBe(
      originalSource,
    )

    // Export portable setlist bundle (.zip) offline and import it back (SET-05)
    await page.getByTestId('setlist-more').click()
    await page.getByRole('menuitem', { name: t('setlist.exportBundle') }).click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: t('export.save') }).click()
    const download = await downloadPromise
    const zipPath = await download.path()
    expect(zipPath).toBeTruthy()
    const zipBytes = await readFile(zipPath)

    await page.getByRole('link', { name: t('setlists.backToList') }).click()
    await page.getByTestId('import-setlist').click()
    await page.getByTestId('setlist-import-input').setInputFiles({
      name: 'sunday-morning-setlist.zip',
      mimeType: 'application/zip',
      buffer: zipBytes,
    })
    await expect(page.getByTestId('setlist-import-preview')).toBeVisible()
    await page.getByTestId('setlist-import-confirm').click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Sunday Morning')
    await expect(page.getByTestId('setlist-entry-row')).toHaveCount(2)
    expect(await session.violations()).toEqual([])
  })

  test('2. offline Performance Mode: display prefs, transposition + Save as New, auto-scroll, simulated Wake Lock failure/reacquire, zero API requests, light+dark axe', async () => {
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    const beforeSong1Arr = await readDatabase(session.page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    const canonicalSource = (beforeSong1Arr?.record as { source?: string } | undefined)?.source
    await session.close()

    // Launch offline with simulated Wake Lock that fails while __wakeLockFail is true, then succeeds on visibility return
    session = await launch(profile, { offline: true })
    const { page, context } = session
    await context.addInitScript(() => {
      ;(window as unknown as { __wakeLockFail: boolean }).__wakeLockFail = true
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: () => {
            if ((window as unknown as { __wakeLockFail?: boolean }).__wakeLockFail === true) {
              return Promise.reject(new Error('Simulated low-power denial'))
            }
            return Promise.resolve({
              released: false,
              release: () => Promise.resolve(),
              addEventListener: () => undefined,
              removeEventListener: () => undefined,
            })
          },
        },
      })
    })

    const apiRequests: string[] = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/')) apiRequests.push(req.url())
    })

    // Direct cold URL launch into Performance Mode for Alice's first seeded setlist
    await page.goto(`${proxy.origin}/perform/setlist/70000001-0000-4000-8000-000000000001`)
    await expect(page.getByTestId('performance-view')).toBeVisible()
    await expect(page.getByTestId('sidebar')).toHaveCount(0)
    await expect(page.getByTestId('tab-bar')).toHaveCount(0)
    await expect(page.getByTestId('chart')).toBeVisible()

    // Simulated Wake Lock failure displays COPY.md banner; visibility return reacquires cleanly
    await expect(page.getByTestId('wake-lock-banner')).toContainText(
      t('perform.wakeLockUnavailable'),
    )
    await page.evaluate(() => {
      ;(window as unknown as { __wakeLockFail: boolean }).__wakeLockFail = false
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('wake-lock-banner')).toHaveCount(0)

    // Navigate Next / Previous song & Song Jump
    await expect(page.getByTestId('perf-position')).toContainText('1 of 2')
    await page.getByTestId('perf-next-song').click()
    await expect(page.getByTestId('perf-position')).toContainText('2 of 2')
    await page.getByTestId('perf-prev-song').click()
    await expect(page.getByTestId('perf-position')).toContainText('1 of 2')

    // Adjust Display Preferences: larger font, Dark + High Contrast theme, Lyrics only -> check dark dialog axe
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-font-increase').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await expect(page.locator('html')).toHaveAttribute('data-perf-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-perf-contrast', 'high')
    // Dark high-contrast axe check WITH portaled dialog open!
    expect(await seriousAxeViolations(page, 'perf-dark-dialog')).toEqual([])
    await page.getByTestId('perf-mode-lyrics').click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('chart-chord')).toHaveCount(0)

    // Reload offline -> display preferences persist!
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-perf-theme', 'dark')
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')

    // Switch back to chords and test Key & Capo + Save as New Arrangement (PERF-07)
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-mode-chords').click()
    await page.getByRole('button', { name: t('action.done') }).click()

    await page.getByTestId('perf-open-key').click()
    // Seeded song is keyless -> Save to This Setlist Entry is hidden per PLAN.md §4.
    await expect(page.getByTestId('perf-apply-setlist')).toHaveCount(0)
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-transpose-up').click()
    await page.getByTestId('perf-save-as-new').click()
    await page.getByTestId('perf-new-arr-name').fill('Performance Copy')
    await page.getByTestId('perf-save-transposed-confirm').click()
    await expect(page.getByTestId('perf-save-transposed-dialog')).toHaveCount(0)

    // Auto-scroll start, manual wheel pause, and reset
    await page.getByTestId('perf-autoscroll-toggle').click()
    await page.getByTestId('perf-scroll-area').dispatchEvent('wheel')
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await page.getByTestId('perf-autoscroll-reset').click()

    // Original arrangement untouched and zero API requests ever fired during performance
    const afterSong1Arr = await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`, {
      store: 'arrangements',
      key: ALICE_ARR_1,
    })
    expect((afterSong1Arr?.record as { source?: string } | undefined)?.source).toBe(canonicalSource)
    expect(apiRequests).toEqual([])
    expect(await session.violations()).toEqual([])
  })

  test('2b. Slice E1 offline stage performance: chord popover, Next Up, section drawer, 15%-overlap page turn + e.repeat, HID pedals, per-song zoom/speed & duration runtime @webkit', async () => {
    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    await session.close()

    session = await launch(profile, {
      offline: true,
      viewport: { width: 390, height: 844 },
      touch: true,
    })
    const { page } = session

    // Paste two multi-section songs with {duration}, {key}, {tempo} offline via Import Charts
    const fillerLines = Array.from(
      { length: 14 },
      (_, i) => `[G]Verse lyric line ${i + 1} [C]with chords`,
    ).join('\n')
    const songOneChart = [
      '{title: Stage Opener}',
      '{key: G}',
      '{tempo: 78}',
      '{duration: 3:00}',
      '{sov: Verse 1}',
      '[G/B]Grace [C]and peace [Weird99]forever',
      fillerLines,
      '{eov}',
      '{soc: Chorus}',
      '[D]Sing [Em]aloud [C]with joy',
      fillerLines,
      '{eoc}',
      '{sob: Bridge}',
      '[C]Lift [G]every voice',
      '{eob}',
    ].join('\n')

    const songTwoChart = [
      '{title: Quiet Closer}',
      '{key: D}',
      '{tempo: 72}',
      '{duration: 4:10}',
      '{sov: Verse 1}',
      '[D]Softly [A]now',
      '{eov}',
    ].join('\n')

    for (const raw of [songOneChart, songTwoChart]) {
      await page.goto(`${proxy.origin}/import`)
      await page.getByTestId('import-paste').fill(raw)
      await page.getByRole('button', { name: t('action.reviewPaste') }).click()
      await page.getByTestId('import-commit').click()
      await expect(page.getByTestId('import-done')).toBeVisible()
    }

    // Open Song View for Stage Opener -> verify duration pill and tap-any-chord popover + 44x44 + axe
    await page.goto(`${proxy.origin}/library`)
    await page.getByTestId('library-search').fill('Stage Opener')
    await page.getByRole('link', { name: /Stage Opener/ }).click()
    await expect(page.getByTestId('song-duration-pill')).toHaveText('3:00')

    await page.locator('button[data-chord-button]').first().click()
    await expect(page.getByTestId('chord-diagram-popover')).toBeVisible()
    await expect(page.getByTestId('chord-popover-title')).toHaveText('G/B')
    const guitarSize = await page.getByTestId('chord-diagram-popover').evaluate((el) => ({
      width: (el as HTMLElement).offsetWidth,
      height: (el as HTMLElement).offsetHeight,
    }))
    // Switch to Piano preview and verify card keeps the exact same dimensions & 3-octave SVG never overflows
    await page.getByTestId('chord-popover-piano').click()
    const pianoSize = await page.getByTestId('chord-diagram-popover').evaluate((el) => ({
      width: (el as HTMLElement).offsetWidth,
      height: (el as HTMLElement).offsetHeight,
    }))
    expect(pianoSize).toEqual(guitarSize)
    const pianoOverflow = await page.evaluate(() => {
      const pop = document.querySelector<HTMLElement>('[data-testid="chord-diagram-popover"]')
      const svg = pop?.querySelector('svg')
      if (!pop || !svg) return true
      return svg.getBoundingClientRect().right > pop.getBoundingClientRect().right + 1
    })
    expect(pianoOverflow).toBe(false)
    // Popover action buttons are all >=44×44
    const smallPopoverButtons = await page.evaluate(() => {
      const bad: string[] = []
      for (const btn of document.querySelectorAll<HTMLElement>(
        '[data-slot="popover-content"] button',
      )) {
        const box = btn.getBoundingClientRect()
        if (box.width < 43.5 || box.height < 43.5)
          bad.push(`${btn.textContent.trim()}:${box.width}x${box.height}`)
      }
      return bad
    })
    expect(smallPopoverButtons).toEqual([])
    expect(await seriousAxeViolations(page, 'e1-song-chord-popover')).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('chord-diagram-popover')).toHaveCount(0)

    // Create a setlist with both songs (override Key A + Capo 2 on Song 1; Key E + Capo 2 + Cue on Song 2)
    await page.goto(`${proxy.origin}/setlists`)
    await page.getByTestId('create-setlist').click()
    await page.getByTestId('setlist-name-input').fill('E1 Stage Run')
    await page.getByTestId('setlist-form-submit').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('E1 Stage Run')

    await page.getByTestId('add-song-to-setlist').click()
    await page.getByTestId('song-picker-search').fill('Stage Opener')
    await page.getByTestId('song-picker-select').first().click()
    await page.getByTestId('song-picker-search').fill('Quiet Closer')
    await page.getByTestId('song-picker-select').first().click()
    await page.getByRole('button', { name: t('action.done') }).click()

    // Truthful total setlist runtime: 3:00 + 4:10 = 7:10
    await expect(page.getByTestId('setlist-runtime')).toHaveText(
      format('setlist.runtime.full', { duration: '7:10' }),
    )

    const row1 = page.getByTestId('setlist-entry-row').nth(0)
    await row1.getByTestId('entry-expand').click()
    await row1.getByTestId('entry-key-select').selectOption('A')
    await expect(row1.getByTestId('entry-key-badge')).toHaveText('A')
    await row1.getByTestId('entry-capo-select').selectOption('2')
    await expect(row1.getByTestId('entry-capo-badge')).toHaveText('Capo 2')

    const row2 = page.getByTestId('setlist-entry-row').nth(1)
    await row2.getByTestId('entry-expand').click()
    await row2.getByTestId('entry-key-select').selectOption('E')
    await expect(row2.getByTestId('entry-key-badge')).toHaveText('E')
    await row2.getByTestId('entry-capo-select').selectOption('2')
    await expect(row2.getByTestId('entry-capo-badge')).toHaveText('Capo 2')
    await row2.getByTestId('entry-notes-input').fill('Keys pad swell')
    await row2.getByTestId('entry-save-notes').click()
    await expect(row2.getByTestId('entry-notes-preview')).toHaveText('Keys pad swell')

    // Start Performance Mode at 390×844 mobile viewport
    await page.getByTestId('start-performance').click()
    await expect(page.getByTestId('performance-view')).toBeVisible()
    await expect(page.getByTestId('perf-title')).toHaveText('Stage Opener')

    // Zero horizontal overflow at 390px mobile
    const overflow390 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(overflow390).toBe(false)

    // Next Up footer displays title, effective key/capo, tempo, and cue
    await expect(page.getByTestId('perf-next-up-title')).toHaveText('Quiet Closer')
    await expect(page.getByTestId('perf-next-up-key')).toHaveText('E · Capo 2')
    await expect(page.getByTestId('perf-next-up-tempo')).toHaveText('72 BPM')
    await expect(page.getByTestId('perf-next-up-cue')).toHaveText('Keys pad swell')

    // Setlist Order dialog shows total runtime
    await page.getByTestId('perf-open-jump').click()
    await expect(page.getByTestId('perf-jump-runtime')).toHaveText(
      format('setlist.runtime.full', { duration: '7:10' }),
    )
    await page.getByRole('button', { name: t('action.done') }).click()

    // Chord popover honors transpose + capo, dark high-contrast axe clean with popover open
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    // Per-song zoom on Song 1 -> 20px (isolated from Song 2)
    await page.getByTestId('perf-font-increase').click()
    await page.getByRole('button', { name: t('action.done') }).click()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')

    await page.locator('button[data-chord-button]').first().click()
    await expect(page.getByTestId('chord-diagram-popover')).toBeVisible()
    await expect(page.getByTestId('chord-popover-subtitle')).toContainText('Capo 2')
    expect(await seriousAxeViolations(page, 'e1-perf-dark-chord-popover')).toEqual([])

    // Smart 15%-overlap PageDown closes popover & scrolls; repeated keyboard.down (e.repeat) does not re-scroll
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.keyboard.down('PageDown')
    await expect(page.getByTestId('chord-diagram-popover')).toHaveCount(0)
    await expect
      .poll(() => page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100)
    const afterFirstTurn = await page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop)
    // Repeated keydown fires with repeat: true and must not advance further
    await page.keyboard.down('PageDown')
    await page.keyboard.up('PageDown')
    const afterRepeat = await page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop)
    expect(afterRepeat).toBe(afterFirstTurn)

    // Section-jump drawer jumps to Bridge and pauses auto-scroll
    await page.getByTestId('perf-autoscroll-toggle').click()
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('perf-open-sections').click()
    await expect(page.getByTestId('perf-section-drawer')).toBeVisible()
    await page.getByTestId('perf-section-item').nth(2).click()
    await expect(page.getByTestId('perf-section-drawer')).toHaveCount(0)
    await expect(page.getByTestId('perf-autoscroll-toggle')).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    // Timed {duration} scroll pill shown and toggles cleanly
    await expect(page.getByTestId('perf-scroll-mode')).toContainText('Timed 3:00')
    await page.getByTestId('perf-scroll-mode').click()
    await expect(page.getByTestId('perf-scroll-mode')).toHaveAttribute('aria-pressed', 'false')

    // Configure pedal bindings via Display -> Foot pedal & keys (Up & Down Arrows preset)
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-open-pedals').click()
    await page.getByTestId('pedal-preset-select').selectOption('arrowsVertical')
    await page.getByRole('button', { name: t('action.done') }).click()

    // Reload offline -> per-song zoom (20px on Song 1) and custom pedal preset persist
    await page.reload()
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '20')
    await page.getByTestId('perf-autoscroll-reset').click()
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() => page.getByTestId('perf-scroll-area').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100)

    // Song 2 keeps default 18px zoom and displays End of setlist
    await page.getByTestId('perf-next-song').click()
    await expect(page.getByTestId('perf-title')).toHaveText('Quiet Closer')
    await expect(page.getByTestId('performance-view')).toHaveAttribute('data-perf-font', '18')
    await expect(page.getByTestId('perf-end-of-setlist')).toBeVisible()
    expect(await session.violations()).toEqual([])
  })

  test('2c. Slice E2 offline BPM pulse strip, 1-bar count-in, silent fallback, synthetic-waveform tuner & responsive/axe checks @webkit', async () => {
    test.setTimeout(120_000)

    session = await launch(profile)
    await enrollAlice(session.page, proxy.origin)
    await session.close()

    session = await launch(profile, {
      offline: true,
      viewport: { width: 390, height: 844 },
      touch: true,
    })
    const { page } = session

    // Inject controllable Web Audio (for deterministic silent-fallback & synthetic tuner waveforms)
    await page.addInitScript(() => {
      type E2TestState = {
        mode: 'blocked' | 'tuner'
        freqHz: number
        stoppedTracks: number
      }
      const state: E2TestState = { mode: 'blocked', freqHz: 82.407, stoppedTracks: 0 }
      ;(window as unknown as { __e2Audio: E2TestState }).__e2Audio = state

      class MockAudioContext {
        state = state.mode === 'blocked' ? 'suspended' : 'running'
        sampleRate = 48_000
        currentTime = 0
        destination = {}
        resume() {
          if (state.mode === 'blocked') {
            return Promise.reject(new Error('autoplay-blocked'))
          }
          this.state = 'running'
          return Promise.resolve()
        }
        close() {
          this.state = 'closed'
          return Promise.resolve()
        }
        createMediaStreamSource() {
          return { connect: () => undefined, disconnect: () => undefined }
        }
        createAnalyser() {
          return {
            fftSize: 4096,
            smoothingTimeConstant: 0,
            disconnect: () => undefined,
            getFloatTimeDomainData(target: Float32Array) {
              const f = state.freqHz
              const sr = 48_000
              for (let i = 0; i < target.length; i++) {
                const tSec = i / sr
                target[i] =
                  0.35 *
                  (Math.sin(2 * Math.PI * f * tSec) + 0.55 * Math.sin(2 * Math.PI * f * 2 * tSec))
              }
            },
          }
        }
      }

      Object.defineProperty(window, 'AudioContext', {
        value: MockAudioContext,
        configurable: true,
        writable: true,
      })

      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          getUserMedia: () =>
            Promise.resolve({
              getTracks: () => [
                {
                  stop: () => {
                    state.stoppedTracks += 1
                  },
                  addEventListener: () => undefined,
                  removeEventListener: () => undefined,
                },
              ],
            }),
        },
        configurable: true,
      })
    })

    await page.clock.install()
    await page.goto(`${proxy.origin}/perform/song/${ALICE_SONG_1}`)
    await expect(page.getByTestId('perf-timing-strip')).toBeVisible()

    const checkViewportTargetsAndOverflow = async (width: number) => {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(width)
      await expect
        .poll(() =>
          page.evaluate(() => {
            const els = document.querySelectorAll<HTMLElement>(
              '[data-testid="perf-timing-strip"] button, [data-testid="perf-timing-popover"] button, [data-testid="tuner-dialog"] button, [data-testid="tools-view"] button',
            )
            const bad: string[] = []
            for (const el of els) {
              const style = getComputedStyle(el)
              if (style.display === 'none' || style.visibility === 'hidden') continue
              const box = el.getBoundingClientRect()
              if (box.width === 0 || box.height === 0) continue
              if (box.width < 43.5 || box.height < 43.5) {
                bad.push(
                  `${el.getAttribute('data-testid') ?? el.textContent.trim()}: ${Math.round(box.width)}x${Math.round(box.height)}`,
                )
              }
            }
            return bad
          }),
        )
        .toEqual([])
    }

    // Set 120 BPM & 12/8 meter via popover and verify 390 px overflow + 44x44 targets during 1-bar count-in
    await page.getByTestId('perf-timing-trigger').click()
    await expect(page.getByTestId('perf-timing-popover')).toBeVisible()
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('perf-meter-12-8').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('perf-timing-popover')).toHaveCount(0)
    await expect(page.getByTestId('perf-beat-pip')).toHaveCount(12)

    // Switch back to 4/4 for deterministic 4-beat count-in & advance with page.clock (zero real sleeps)
    await page.getByTestId('perf-timing-trigger').click()
    await page.getByTestId('perf-meter-4-4').click()
    await page.keyboard.press('Escape')

    const pageNow = await page.evaluate(() => Date.now())
    await page.clock.pauseAt(pageNow + 5_000)
    await page.getByTestId('perf-count-in').click()
    await expect(page.getByTestId('perf-count-in-badge')).toHaveText(
      format('perform.timing.countInProgress', { beat: 1, total: 4 }),
    )
    await checkViewportTargetsAndOverflow(390)

    // Toggle audible click ON while AudioContext is blocked -> graceful silent fallback notice while visual count-in advances
    const triggerText = (await page.getByTestId('perf-timing-trigger').textContent()) ?? ''
    const activeBpm = Number.parseInt(triggerText, 10)
    expect(activeBpm).toBeGreaterThanOrEqual(20)
    const oneBeatMs = Math.round(60_000 / activeBpm)

    await page.getByTestId('perf-click-toggle').click()
    await expect(page.getByTestId('perf-audio-fallback')).toBeVisible()
    await page.clock.runFor(oneBeatMs + 40)
    await expect(page.getByTestId('perf-count-in-badge')).toHaveText(
      format('perform.timing.countInProgress', { beat: 2, total: 4 }),
    )

    // Verify 820 px tablet and 1280 px desktop fit cleanly with zero overflow
    await page.setViewportSize({ width: 820, height: 1180 })
    await checkViewportTargetsAndOverflow(820)
    await page.setViewportSize({ width: 1280, height: 800 })
    await checkViewportTargetsAndOverflow(1280)
    await page.setViewportSize({ width: 390, height: 844 })

    // Switch mock audio to tuner mode, open offline Tuner, verify synthetic Guitar E2 + sharp A4 pitch detection & clean track stop
    await page.evaluate(() => {
      ;(window as unknown as { __e2Audio: { mode: string; freqHz: number } }).__e2Audio.mode =
        'tuner'
    })
    await page.getByTestId('perf-open-tuner').click()
    await expect(page.getByTestId('tuner-dialog')).toBeVisible()
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('tuner-preset-guitar').click()
    await page.getByTestId('tuner-toggle').click()
    await page.clock.runFor(120)
    await expect(page.getByTestId('tuner-note')).toHaveText('E2')
    await expect(page.getByTestId('tuner-direction')).toHaveText(t('tuner.inTune'))
    await expect(page.getByTestId('tuner-needle')).toBeVisible()

    // Switch to Chromatic and feed sharp A4 (+18 cents)
    await page.getByTestId('tuner-preset-chromatic').click()
    await page.evaluate(() => {
      ;(window as unknown as { __e2Audio: { freqHz: number } }).__e2Audio.freqHz =
        440 * 2 ** (18 / 1200)
    })
    await page.clock.runFor(180)
    await expect(page.getByTestId('tuner-note')).toHaveText('A4')
    await expect(page.getByTestId('tuner-direction')).toHaveText(t('tuner.tuneDown'))

    // Resume virtual clock before axe-core (axe uses setTimeout internally)
    await page.clock.resume()

    // Light mode axe scan with Tuner open
    expect(await seriousAxeViolations(page, 'e2-tuner-light')).toEqual([])

    // Close Tuner -> microphone track stopped cleanly
    await page.getByTestId('tuner-close').click()
    await expect(page.getByTestId('tuner-dialog')).toHaveCount(0)
    const stoppedCount = await page.evaluate(
      () => (window as unknown as { __e2Audio: { stoppedTracks: number } }).__e2Audio.stoppedTracks,
    )
    expect(stoppedCount).toBeGreaterThanOrEqual(1)

    // Dark high-contrast axe scan with timing strip active
    await page.getByTestId('perf-open-display').click()
    await page.getByTestId('perf-theme-dark').click()
    await page.getByTestId('perf-contrast-high').click()
    await page.getByRole('button', { name: t('action.done') }).click()
    expect(await seriousAxeViolations(page, 'e2-timing-dark-high-contrast')).toEqual([])

    // Standalone Tools tab offline: Metronome + Tuner without any song selected & /drafts redirect
    await page.goto(`${proxy.origin}/tools`)
    await expect(page.getByTestId('tools-view')).toBeVisible()
    await expect(page.getByTestId('tools-metro-bpm')).toHaveText('80')
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('tools-meter-6-8').click()
    await expect(page.getByTestId('tools-beat-pip')).toHaveCount(6)
    await page.getByTestId('tools-metro-count-in').click()
    await expect(page.getByTestId('tools-count-in-badge')).toHaveText(
      format('perform.timing.countInProgress', { beat: 1, total: 6 }),
    )
    await page.getByTestId('tools-metro-click').click()
    await expect(page.getByTestId('tools-audio-fallback')).toBeVisible()
    expect(await seriousAxeViolations(page, 'e2-tools-metronome')).toEqual([])

    await page.evaluate(() => {
      const audio = (window as unknown as { __e2Audio: { mode: string; freqHz: number } }).__e2Audio
      audio.mode = 'tuner'
      audio.freqHz = 440
    })
    await page.getByTestId('tools-tab-tuner').click()
    await expect(page.getByTestId('tools-tuner-panel')).toBeVisible()
    await checkViewportTargetsAndOverflow(390)
    await page.getByTestId('tuner-toggle').click()
    await expect(page.getByTestId('tuner-note')).toHaveText('A4')
    await expect(page.getByTestId('tuner-direction')).toHaveText(t('tuner.inTune'))
    expect(await seriousAxeViolations(page, 'e2-tools-tuner')).toEqual([])
    await page.getByTestId('tools-tab-metronome').click()
    const stoppedAfterTools = await page.evaluate(
      () => (window as unknown as { __e2Audio: { stoppedTracks: number } }).__e2Audio.stoppedTracks,
    )
    expect(stoppedAfterTools).toBeGreaterThanOrEqual(1)

    await page.goto(`${proxy.origin}/drafts`)
    await expect(page).toHaveURL(/\/library\?status=drafts$/)

    expect(await session.violations()).toEqual([])
  })
})

test.describe('Slice C1: multi-tab Update Ready guard & SemVer About visibility', () => {
  let server: StaticServer
  let profile: string
  let session: AppSession | undefined

  test.beforeEach(async () => {
    server = await StaticServer.start(BUILD_A.dir)
    profile = await newProfile()
  })

  test.afterEach(async () => {
    await session?.close()
    session = undefined
    await server.stop()
    await removeProfile(profile)
  })

  test('3. Settings shows package SemVer (<sha>) + build ID, and Refresh refuses while another tab performs via in-app navigation', async () => {
    session = await launch(profile)
    const { page: tab1, context } = session

    const isPerformingLockHeld = () =>
      tab1.evaluate(async () => {
        const snapshot = await navigator.locks.query()
        return (snapshot.held ?? []).some((lock) => lock.name === 'alabaster-performing')
      })

    // Install Build A and verify Settings -> About semantic version & build ID
    const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
      .version
    const versionPattern = new RegExp(`^v${appVersion.replaceAll('.', '\\.')} \\([0-9a-f]{7}\\)$`)
    await tab1.goto(`${server.origin}/settings`)
    await waitForShell(tab1, 'verified')
    await expect(tab1.getByRole('button', { name: t('action.signIn') })).toBeVisible()
    await expect(tab1.getByTestId('app-version')).toHaveText(versionPattern)
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_A.id)

    // Open Tab 2 on /library and enter Performance via in-app client-side navigation (AM1)
    const tab2 = await context.newPage()
    await tab2.goto(`${server.origin}/library`)
    await waitForShell(tab2, 'verified')
    await expect(
      tab2.getByTestId('library-gate').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    await tab2.evaluate((id) => {
      // Navigate through Vue Router via link click simulation on same-document history
      const a = document.createElement('a')
      a.href = `/perform/song/${id}`
      document.body.append(a)
      window.history.pushState({}, '', `/perform/song/${id}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
      a.remove()
    }, ALICE_SONG_1)
    await expect(tab2.getByTestId('performance-view')).toBeVisible()
    await expect.poll(isPerformingLockHeld, { timeout: 10_000 }).toBe(true)

    // Stage Build B in background -> Update Ready shows on Tab 1, stays hidden on performing Tab 2
    server.setRoot(BUILD_B.dir)
    await checkForUpdate(tab1)
    await expect
      .poll(() => workerStates(tab1), { timeout: 20_000 })
      .toEqual({ active: 'activated', waiting: 'installed', installing: null })

    await expect(tab1.getByTestId('update-ready-banner')).toContainText(t('update.ready'))
    await expect(tab2.getByTestId('update-ready-banner')).toHaveCount(0)

    // Tab 1 clicks Refresh while Tab 2 is performing -> refused calmly, Build A stays active
    await tab1.getByTestId('update-refresh').click()
    await expect(tab1.getByTestId('update-blocked')).toHaveText(t('update.blocked.performing'))
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_A.id)

    // Tab 2 exits Performance Mode via in-app Back button -> wait for route exit, SongView LibraryGate mount & shared lock release
    await tab2.getByTestId('perf-exit').click()
    await expect(tab2.getByTestId('performance-view')).toHaveCount(0)
    await expect(tab2).not.toHaveURL(/\/perform\//)
    await expect(
      tab2.getByTestId('library-gate').getByRole('button', { name: t('action.signIn') }),
    ).toBeVisible()
    await expect.poll(isPerformingLockHeld, { timeout: 10_000 }).toBe(false)

    // Tab 1 clicks Refresh again -> Build B activates and Tab 1 reloads cleanly onto Build B
    await tab1.getByTestId('update-refresh').click()
    await expect(tab1.getByTestId('app-build')).toHaveText(BUILD_B.id, { timeout: 20_000 })
    await waitForShell(tab1, 'verified')
    await openSettings(tab1)
    await expect(tab1.getByTestId('app-version')).toHaveText(versionPattern)
    expect(await session.violations()).toEqual([])
  })
})
