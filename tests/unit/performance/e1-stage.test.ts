import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'

import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import type { ResolvedSetlistEntry } from '@/db/library/live'
import {
  BACKUP_PREFERENCE_KEYS,
  MAX_SONG_STAGE_OVERRIDES,
  PREFERENCE_DEFAULTS,
  readPreference,
  setSongStageOverride,
  writePreference,
} from '@/db/library/preferences'
import { libraryTables } from '@/db/records'
import {
  durationToPxPerSec,
  MIN_DURATION_SCROLL_SECONDS,
  nearestSpeedStep,
} from '@/performance/auto-scroll'
import { buildNextUpInfo, resolveNextUpKey } from '@/performance/next-up'
import { computePageTurnTarget, createPedalGate } from '@/performance/page-turn'
import {
  actionForPedalKey,
  activePedalPreset,
  bindPedalKey,
  DEFAULT_PEDAL_BINDINGS,
  deduplicatePedalBindings,
  formatPedalKey,
  normalizePedalKey,
  PEDAL_PRESETS,
} from '@/performance/pedals'
import { summarizeSetlistDuration } from '@/setlists/duration'
import { canQuickStart, sameSelection, summarizeReadiness } from '@/setlists/readiness'

import { enrolledLibrary } from '../../support/library-session'

function makeEntry(overrides: {
  id: string
  title?: string
  source?: string
  keyOverride?: string | null
  capoOverride?: number | null
  notes?: string
  status?: ResolvedSetlistEntry['status']
}): ResolvedSetlistEntry {
  const status = overrides.status ?? 'ok'
  return {
    entry: {
      id: overrides.id,
      libraryId: 'lib-1',
      revision: 1,
      updatedAt: 1,
      deletedAt: null,
      setlistId: 'sl-1',
      position: 0,
      arrangementId: `arr-${overrides.id}`,
      keyOverride: overrides.keyOverride ?? null,
      capoOverride: overrides.capoOverride ?? null,
      ...(overrides.notes === undefined ? {} : { notes: overrides.notes }),
      arrangementName: 'Original',
      songTitle: overrides.title ?? 'Song',
    },
    status,
    arrangement:
      status === 'missing'
        ? null
        : {
            id: `arr-${overrides.id}`,
            libraryId: 'lib-1',
            revision: 1,
            updatedAt: 1,
            deletedAt: null,
            songId: `song-${overrides.id}`,
            name: 'Original',
            source: overrides.source ?? '{title: Song}\n[G]Line',
          },
    song:
      status === 'missing'
        ? null
        : {
            id: `song-${overrides.id}`,
            libraryId: 'lib-1',
            revision: 1,
            updatedAt: 1,
            deletedAt: null,
            title: overrides.title ?? 'Song',
            titleSort: (overrides.title ?? 'Song').toLowerCase(),
            language: 'en',
            isFavorite: 0,
            isDraft: 0,
            isArchived: status === 'archived' ? 1 : 0,
          },
    siblings: [],
  }
}

describe('#63 local setlist readiness', () => {
  const first = makeEntry({ id: 'first', source: '{duration: 2:10}' })
  const repeated = { ...first, entry: { ...first.entry, id: 'repeat' } }
  const missing = makeEntry({ id: 'missing', status: 'missing' })
  const archived = makeEntry({ id: 'archived', status: 'archived', source: '{duration: 0}' })
  const setlist = {
    id: 'sl-1',
    libraryId: 'lib-1',
    name: 'Checklist',
    revision: 1,
    updatedAt: 1,
    deletedAt: null,
    isArchived: true,
  }

  it('counts each slot, flags archived but usable entries and never times missing arrangements', () => {
    const entries = [first, { ...missing, arrangement: first.arrangement }, repeated, archived]
    const result = summarizeReadiness(entries)
    expect(result).toMatchObject({
      usable: 3,
      missing: 1,
      archived: 1,
      timedCount: 2,
      unknown: 2,
      totalSeconds: 260,
      totalCount: 4,
    })
    expect(result.issues.map(({ number }) => number)).toEqual([2, 4])
    expect(summarizeReadiness([missing]).usable).toBe(0)
    expect(summarizeReadiness([]).usable).toBe(0)
    expect(canQuickStart({ setlist, entries: [first, repeated] })).toBe(true)
    expect(canQuickStart({ setlist, entries: [archived] })).toBe(false)
    expect(canQuickStart({ setlist, entries: [] })).toBe(false)
    expect(canQuickStart({ setlist: null, entries: [] })).toBe(false)
  })

  it('allows note-only refreshes, not position, reference or availability changes', () => {
    const entries = [first, missing, repeated]
    const saved = { ...first, entry: { ...first.entry, revision: 2, notes: 'Check doors' } }
    expect(sameSelection(entries, [saved, missing, repeated], 'repeat')).toBe(true)
    expect(sameSelection(entries, [repeated, missing, first], 'repeat')).toBe(false)
    expect(sameSelection(entries, [first, missing], 'repeat')).toBe(false)
    expect(sameSelection(entries, entries, 'missing')).toBe(false)
    expect(sameSelection([missing, archived], [missing, archived], null)).toBe(true)
    expect(sameSelection([missing], [missing], null)).toBe(false)
    expect(sameSelection([first], [{ ...first, status: 'archived' }], null)).toBe(false)
    expect(
      sameSelection(
        [first],
        [{ ...first, entry: { ...first.entry, arrangementId: 'changed' } }],
        null,
      ),
    ).toBe(false)
  })
})

describe('Slice E1 page-turn scrolling & pedal debounce (PERF-10)', () => {
  it('advances by 85% (15% overlap) and snaps Page Down above straddling lines', () => {
    // 600px viewport -> 510px base step (90px overlap)
    const plain = computePageTurnTarget({
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 600,
      direction: 1,
    })
    expect(plain).toEqual({ targetTop: 510, moved: true })

    // Line straddling 510 ([490, 540]) snaps upward to 482 (>= minProgress 255)
    const snapped = computePageTurnTarget({
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 600,
      direction: 1,
      lineBounds: [
        { top: 430, bottom: 480 },
        { top: 490, bottom: 540 },
        { top: 550, bottom: 600 },
      ],
    })
    expect(snapped).toEqual({ targetTop: 482, moved: true })

    // Edge clamping at bottom & top
    expect(
      computePageTurnTarget({
        scrollTop: 1400,
        scrollHeight: 2000,
        clientHeight: 600,
        direction: 1,
      }),
    ).toEqual({ targetTop: 1400, moved: false })
    expect(
      computePageTurnTarget({
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 600,
        direction: -1,
      }),
    ).toEqual({ targetTop: 0, moved: false })
  })

  it('guarantees zero skipped-line gaps on Page Up across short viewports, large fonts, and wrapped lines', () => {
    const scenarios = [
      {
        name: 'sub-141px very short viewport',
        scrollTop: 300,
        scrollHeight: 1200,
        clientHeight: 110,
        lineBounds: [
          { top: 180, bottom: 235 },
          { top: 240, bottom: 295 },
        ],
      },
      {
        name: 'iPhone landscape ~200px viewport with 58px chord+lyric lines',
        scrollTop: 500,
        scrollHeight: 1600,
        clientHeight: 200,
        lineBounds: [
          { top: 300, bottom: 358 },
          { top: 362, bottom: 420 },
          { top: 424, bottom: 482 },
        ],
      },
      {
        name: 'iPad large 32px stage font (96px lines)',
        scrollTop: 800,
        scrollHeight: 2400,
        clientHeight: 550,
        lineBounds: [
          { top: 290, bottom: 386 },
          { top: 394, bottom: 490 },
          { top: 498, bottom: 594 },
        ],
      },
      {
        name: 'tall wrapped block straddling rawTarget',
        scrollTop: 600,
        scrollHeight: 2000,
        clientHeight: 400,
        lineBounds: [
          { top: 200, bottom: 360 },
          { top: 368, bottom: 440 },
        ],
      },
    ] as const

    for (const s of scenarios) {
      const result = computePageTurnTarget({
        scrollTop: s.scrollTop,
        scrollHeight: s.scrollHeight,
        clientHeight: s.clientHeight,
        direction: -1,
        lineBounds: s.lineBounds,
      })
      expect(result.moved, s.name).toBe(true)
      expect(result.targetTop, s.name).toBeLessThan(s.scrollTop)
      // New bottom edge must reach past the previous scrollTop by at least 15% overlap
      const minOverlapPx = Math.min(
        Math.max(0, Math.floor(s.clientHeight) - 1),
        Math.round(s.clientHeight * 0.15),
      )
      expect(result.targetTop + s.clientHeight, s.name).toBeGreaterThanOrEqual(
        s.scrollTop + minOverlapPx,
      )
    }
  })

  it('suppresses e.repeat and mechanical switch bounce within debounceMs using injected clock', () => {
    let clock = 1000
    const gate = createPedalGate({ debounceMs: 180, now: () => clock })

    expect(gate.allow(false)).toEqual({ allowed: true })
    // Held pedal OS auto-repeat rejected regardless of elapsed time
    clock = 1500
    expect(gate.allow(true)).toEqual({ allowed: false, reason: 'repeat' })
    // Fresh tap after 500ms accepted
    expect(gate.allow(false)).toEqual({ allowed: true })
    // Mechanical switch bounce 90ms later rejected
    clock = 1590
    expect(gate.allow(false)).toEqual({ allowed: false, reason: 'debounce' })
    // Deliberate tap at 180ms accepted
    clock = 1680
    expect(gate.allow(false)).toEqual({ allowed: true })
    // Reset allows immediate next press
    gate.reset()
    expect(gate.allow(false)).toEqual({ allowed: true })
  })
})

describe('Slice E1 HID pedal bindings, Next Up, and setlist runtime (PERF-10)', () => {
  it('normalizes keys, applies presets, clears collisions, and deduplicates partial configs', () => {
    expect(normalizePedalKey({ key: ' ', code: 'Space' })).toBe('Space')
    expect(normalizePedalKey({ key: 'J', code: 'KeyJ' })).toBe('j')
    expect(normalizePedalKey({ key: 'Unidentified', code: 'PageDown' })).toBe('PageDown')
    expect(normalizePedalKey({ key: 'Escape', code: 'Escape' })).toBeNull()
    expect(normalizePedalKey({ key: 'Tab', code: 'Tab' })).toBeNull()
    expect(normalizePedalKey({ key: 'Shift', code: 'ShiftLeft' })).toBeNull()
    expect(formatPedalKey('PageDown')).toBe('Page Down')
    expect(formatPedalKey('j')).toBe('J')

    expect(activePedalPreset(DEFAULT_PEDAL_BINDINGS)).toBe('standard')
    expect(activePedalPreset(PEDAL_PRESETS.arrowsVertical)).toBe('arrowsVertical')

    // Collision clearing moves key cleanly from old owner
    const rebound = bindPedalKey(DEFAULT_PEDAL_BINDINGS, 'toggleAutoScroll', 'PageDown')
    expect(rebound.clearedAction).toBe('pageDown')
    expect(rebound.next.toggleAutoScroll).toBe('PageDown')
    expect(rebound.next.pageDown).toBeNull()
    expect(actionForPedalKey(rebound.next, 'PageDown')).toBe('toggleAutoScroll')
    expect(activePedalPreset(rebound.next)).toBeNull()

    // Partial stored config merges with defaults and deduplicates
    const merged = deduplicatePedalBindings({ pageDown: 'ArrowRight' })
    expect(merged.pageDown).toBe('ArrowRight')
    expect(merged.nextSong).toBeNull()
    expect(merged.pageUp).toBe('PageUp')
  })

  it('builds Next Up metadata accurately across overrides, keyless charts, mode mismatch, and missing entries', () => {
    expect(resolveNextUpKey('G', 'A')).toBe('A')
    expect(resolveNextUpKey(null, 'A')).toBeNull()
    expect(resolveNextUpKey('NotAKey', 'A')).toBeNull()
    expect(resolveNextUpKey('G', 'Em')).toBe('E') // preserves chart's major mode

    const normal = makeEntry({
      id: 'e2',
      title: 'Be Thou My Vision',
      source: '{title: Be Thou My Vision}\n{key: D}\n{tempo: 72}\n[D]Be Thou',
      keyOverride: 'E',
      capoOverride: 2,
      notes: 'Acoustic intro 4 bars',
    })
    expect(
      buildNextUpInfo(normal, { capoApplicable: true, fallbackArrangementName: 'Untitled' }),
    ).toEqual({
      entryId: 'e2',
      title: 'Be Thou My Vision',
      effectiveKey: 'E',
      effectiveCapo: 2,
      tempo: '72',
      tempoIsBpm: true,
      cue: 'Acoustic intro 4 bars',
      status: 'ok',
    })
    // Piano hides capo
    expect(
      buildNextUpInfo(normal, { capoApplicable: false, fallbackArrangementName: 'Untitled' })
        ?.effectiveCapo,
    ).toBe(0)

    // "{tempo: 72 bpm}" normalizes cleanly to "72" (avoiding "72 bpm BPM"); descriptive stays raw
    const suffixedBpm = makeEntry({
      id: 'e2b',
      title: 'Doxology',
      source: '{title: Doxology}\n{tempo: 72 bpm}\n[G]Praise',
    })
    expect(
      buildNextUpInfo(suffixedBpm, { capoApplicable: true, fallbackArrangementName: 'Untitled' }),
    ).toMatchObject({ tempo: '72', tempoIsBpm: true })
    const descriptiveTempo = makeEntry({
      id: 'e2c',
      title: 'Still',
      source: '{title: Still}\n{tempo: Slowly}\n[C]Hide',
    })
    expect(
      buildNextUpInfo(descriptiveTempo, {
        capoApplicable: true,
        fallbackArrangementName: 'Untitled',
      }),
    ).toMatchObject({ tempo: 'Slowly', tempoIsBpm: false })

    // Missing entry retains title and status
    const missing = makeEntry({ id: 'e3', title: 'Lost Song', status: 'missing' })
    expect(
      buildNextUpInfo(missing, { capoApplicable: true, fallbackArrangementName: 'Untitled' }),
    ).toMatchObject({
      title: 'Lost Song',
      effectiveKey: null,
      effectiveCapo: 0,
      tempo: null,
      status: 'missing',
    })
  })

  it('summarizes full, partial (including missing), and empty setlist durations truthfully', () => {
    const timedA = makeEntry({ id: '1', source: '{title: A}\n{duration: 4:30}\n[G]a' })
    const timedB = makeEntry({ id: '2', source: '{title: B}\n{duration: 3:15}\n[C]b' })
    const untimed = makeEntry({ id: '3', source: '{title: C}\n[D]c' })
    const missing = makeEntry({ id: '4', status: 'missing' })

    expect(summarizeSetlistDuration([timedA, timedB])).toEqual({
      totalSeconds: 465,
      timedCount: 2,
      totalCount: 2,
    })
    expect(summarizeSetlistDuration([timedA, missing])).toEqual({
      totalSeconds: 270,
      timedCount: 1,
      totalCount: 2,
    })
    expect(summarizeSetlistDuration([untimed])).toEqual({
      totalSeconds: 0,
      timedCount: 0,
      totalCount: 1,
    })
  })

  it('derives duration px/s with floor/clamp and maps to nearest manual speed step', () => {
    expect(durationToPxPerSec(600, MIN_DURATION_SCROLL_SECONDS - 1)).toBe(0)
    expect(durationToPxPerSec(0, 240)).toBe(0)
    expect(durationToPxPerSec(120, 240)).toBe(2) // clamped to min 2 px/s
    expect(durationToPxPerSec(7200, 240)).toBe(30)
    expect(nearestSpeedStep(30)).toBe(3)
    expect(nearestSpeedStep(70)).toBe(6)
  })
})

describe('Slice E1 device-local stage preferences & backup exclusion', () => {
  it('persists pedal bindings and per-song overrides resiliently, prunes at 500, and excludes them from backups', async () => {
    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      const db = handle.db
      if (db === null) throw new Error('expected open db')

      expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('perf.pedalBindings')).toBe(
        false,
      )
      expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('perf.songOverrides')).toBe(
        false,
      )

      // Write pedal bindings & song overrides
      const writePedals = await writePreference(
        access,
        env.session,
        'perf.pedalBindings',
        PEDAL_PRESETS.arrowsVertical,
      )
      expect(writePedals.kind).toBe('ok')
      expect(await readPreference(db, env.session.libraryId, 'perf.pedalBindings')).toEqual(
        PEDAL_PRESETS.arrowsVertical,
      )

      const map1 = setSongStageOverride({}, 'song-1', { fontSize: 24, scrollSpeed: 6 }, 1000)
      const map2 = setSongStageOverride(map1, 'song-2', { scrollMode: 'duration' }, 2000)
      await writePreference(access, env.session, 'perf.songOverrides', map2)
      expect(await readPreference(db, env.session.libraryId, 'perf.songOverrides')).toEqual(map2)

      // Corrupt individual entry does not wipe valid entries
      await libraryTables(db).preferences.put({
        key: 'perf.songOverrides',
        libraryId: env.session.libraryId,
        value: {
          'song-1': { fontSize: 24, updatedAt: 1000 },
          'bad-song': { fontSize: 999, updatedAt: 2000 },
        },
        updatedAt: 3000,
      })
      expect(await readPreference(db, env.session.libraryId, 'perf.songOverrides')).toEqual({
        'song-1': { fontSize: 24, updatedAt: 1000 },
      })

      // LRU pruning caps at MAX_SONG_STAGE_OVERRIDES
      let bigMap = PREFERENCE_DEFAULTS['perf.songOverrides']
      for (let i = 0; i < MAX_SONG_STAGE_OVERRIDES + 15; i += 1) {
        bigMap = setSongStageOverride(bigMap, `song-${i}`, { fontSize: 20 }, i + 1)
      }
      expect(Object.keys(bigMap)).toHaveLength(MAX_SONG_STAGE_OVERRIDES)
      expect(bigMap['song-0']).toBeUndefined()
      expect(bigMap[`song-${MAX_SONG_STAGE_OVERRIDES + 14}`]).toEqual({
        fontSize: 20,
        updatedAt: MAX_SONG_STAGE_OVERRIDES + 15,
      })

      // Full backup excludes both device-local keys
      const exported = await exportFullBackup(
        {
          songs: new Map(),
          arrangements: new Map(),
          setlists: new Map(),
          setlistEntries: new Map(),
          tags: new Map(),
          songTags: new Map(),
          preferences: await libraryTables(db).preferences.toArray(),
          partial: false,
          openConflicts: [],
        },
        { fallbackName: 'Untitled', appVersion: '1.2.0' },
      )
      const parsed = await parseBackupBytes(new Uint8Array(await exported.file.blob.arrayBuffer()))
      expect(Object.hasOwn(parsed.manifest.preferences, 'perf.pedalBindings')).toBe(false)
      expect(Object.hasOwn(parsed.manifest.preferences, 'perf.songOverrides')).toBe(false)
    } finally {
      env.close()
    }
  })
})
