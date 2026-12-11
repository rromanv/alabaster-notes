import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { ResolvedSetlistEntry } from '@/db/library/live'
import type { ArrangementRecord, SetlistEntryRecord, SongRecord } from '@/db/records'
import {
  buildFloorSheetPages,
  buildSetlistPrintQuery,
  buildSetlistPrintTitle,
  buildSinglePrintQuery,
  buildSinglePrintTitle,
  buildTwoColumnSpreads,
  CUE_UNIT_WEIGHT,
  estimatePrintBlockHeightPt,
  formatPrintKeySummary,
  formatSetlistRuntimeSummary,
  isIosStandalonePwa,
  MAX_FLOOR_UNITS_PER_PAGE,
  parseSetlistPrintMode,
  parseSetlistPrintQuery,
  parseSinglePrintQuery,
  SETLIST_NOTES_UNITS,
  toIosSafariHref,
  type FloorSheetRow,
} from '@/print/layout'
import {
  createChartParseCache,
  prepareSetlistBooklet,
  prepareSetlistFloorRows,
  prepareSingleChartPrint,
} from '@/print/prepare'

const PRINT_CSS = readFileSync(
  fileURLToPath(new URL('../../../src/client/styles/print.css', import.meta.url)),
  'utf8',
)

function makeSong(id: string, title: string, isArchived: 0 | 1 = 0): SongRecord {
  return {
    id,
    libraryId: 'lib-1',
    title,
    titleSort: title.toLowerCase(),
    language: 'en',
    isFavorite: 0,
    isDraft: 0,
    isArchived,
    revision: 1,
    updatedAt: 1000,
    deletedAt: null,
  }
}

function makeArrangement(
  id: string,
  songId: string,
  name: string,
  source: string,
): ArrangementRecord {
  return {
    id,
    libraryId: 'lib-1',
    songId,
    name,
    source,
    revision: 1,
    updatedAt: 1000,
    deletedAt: null,
  }
}

function makeResolvedEntry(
  idx: number,
  overrides: Partial<{
    status: 'ok' | 'archived' | 'missing'
    title: string
    source: string
    keyOverride: string | null
    capoOverride: number | null
    notes: string | null
    arrangementName: string
    siblingCount: number
  }> = {},
): ResolvedSetlistEntry {
  const status = overrides.status ?? 'ok'
  const songId = `song-${idx}`
  const arrId = `arr-${idx}`
  const title = overrides.title ?? `Song ${idx}`
  const arrName = overrides.arrangementName ?? 'Standard'
  const entry: SetlistEntryRecord = {
    id: `entry-${idx}`,
    libraryId: 'lib-1',
    setlistId: 'setlist-1',
    position: idx - 1,
    arrangementId: arrId,
    keyOverride: overrides.keyOverride ?? null,
    capoOverride: overrides.capoOverride ?? null,
    notes: overrides.notes ?? null,
    arrangementName: arrName,
    songTitle: title,
    revision: 1,
    updatedAt: 1000,
    deletedAt: null,
  }
  if (status === 'missing') {
    return { entry, status: 'missing', arrangement: null, song: null, siblings: [] }
  }
  const source =
    overrides.source ??
    `{title: ${title}}\n{key: G}\n{tempo: 72}\n{time: 4/4}\n{duration: 4:15}\n[G]Grace [C]alone [D]saves`
  const song = makeSong(songId, title, status === 'archived' ? 1 : 0)
  const arr = makeArrangement(arrId, songId, arrName, source)
  const siblings = Array.from({ length: overrides.siblingCount ?? 1 }, (_, n) =>
    n === 0 ? arr : makeArrangement(`${arrId}-${n}`, songId, `Alt ${n}`, source),
  )
  return { entry, status, arrangement: arr, song, siblings }
}

function makeFloorRow(idx: number, cue: string | null = null): FloorSheetRow {
  return {
    position: idx,
    entryId: `entry-${idx}`,
    title: `Song ${idx}`,
    arrangementName: 'Standard',
    status: 'ok',
    effectiveKey: 'G',
    effectiveCapo: 0,
    shapeKey: null,
    tempo: '72',
    tempoIsBpm: true,
    time: '4/4',
    durationLabel: '4:00',
    cue,
  }
}

describe('Slice E3: Stage Floor Sheet layout & pagination calculations', () => {
  it('returns no pages for empty sets and scales single-set tiers across xl/lg/md/sm', () => {
    expect(
      buildFloorSheetPages([{ name: 'Empty', rows: [] }], {
        includeCues: true,
        includeNotes: true,
      }),
    ).toEqual([])

    const small = buildFloorSheetPages(
      [{ name: 'Sunday', rows: Array.from({ length: 4 }, (_, i) => makeFloorRow(i + 1)) }],
      { includeCues: false, includeNotes: false },
    )
    expect(small).toHaveLength(1)
    expect(small[0]?.tier).toBe('xl')
    expect(small[0]?.totalPagesInSet).toBe(1)

    const medium = buildFloorSheetPages(
      [{ name: 'Sunday', rows: Array.from({ length: 8 }, (_, i) => makeFloorRow(i + 1)) }],
      { includeCues: false, includeNotes: false },
    )
    expect(medium).toHaveLength(1)
    expect(medium[0]?.tier).toBe('lg')

    const dense = buildFloorSheetPages(
      [{ name: 'Sunday', rows: Array.from({ length: 11 }, (_, i) => makeFloorRow(i + 1)) }],
      { includeCues: false, includeNotes: false },
    )
    expect(dense).toHaveLength(1)
    expect(dense[0]?.tier).toBe('md')

    const maxSingle = buildFloorSheetPages(
      [{ name: 'Sunday', rows: Array.from({ length: 15 }, (_, i) => makeFloorRow(i + 1)) }],
      { includeCues: false, includeNotes: false },
    )
    expect(maxSingle).toHaveLength(1)
    expect(maxSingle[0]?.tier).toBe('sm')
    expect(maxSingle[0]?.weightedUnits).toBe(15)
  })

  it('budgets setlist notes and cues and preserves weightedUnits <= MAX_FLOOR_UNITS_PER_PAGE even for mixed cued/uncued overflow', () => {
    // 18 cued rows (1.45 each) + 2 uncued rows (1.0 each) + notes (1.5) = 29.6 <= 30,
    // yet indivisible cued weights cannot fit into 2 pages of <= 15 (must expand to 3 pages).
    const rows = [
      ...Array.from({ length: 18 }, (_, i) => makeFloorRow(i + 1, 'Acoustic pad intro')),
      makeFloorRow(19, null),
      makeFloorRow(20, null),
    ]
    const pages = buildFloorSheetPages(
      [{ name: 'Marathon Night', notes: 'Soundcheck at 5pm', rows }],
      { includeCues: true, includeNotes: true },
    )

    expect(pages.length).toBeGreaterThanOrEqual(3)
    expect(pages[0]?.setNotes).toBe('Soundcheck at 5pm')
    expect(pages[1]?.setNotes).toBeNull()
    let seenCount = 0
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i]
      if (page === undefined) continue
      expect(page.pageInSet).toBe(i + 1)
      expect(page.totalPagesInSet).toBe(pages.length)
      expect(page.weightedUnits).toBeLessThanOrEqual(MAX_FLOOR_UNITS_PER_PAGE)
      seenCount += page.rows.length
    }
    expect(seenCount).toBe(rows.length)

    // Verify exact notes + cue weight math on a single-page set
    const singleWithNotes = buildFloorSheetPages(
      [
        {
          name: 'Evening',
          notes: 'Keys pad',
          rows: [makeFloorRow(1, 'Cue 1'), makeFloorRow(2, null)],
        },
      ],
      { includeCues: true, includeNotes: true },
    )
    expect(singleWithNotes).toHaveLength(1)
    expect(singleWithNotes[0]?.weightedUnits).toBeCloseTo(
      SETLIST_NOTES_UNITS + (1 + CUE_UNIT_WEIGHT) + 1,
      2,
    )
  })

  it('emits strictly 1 page per set when multi-set input is provided', () => {
    const pages = buildFloorSheetPages(
      [
        { name: 'Set 1 — Opening', rows: [makeFloorRow(1), makeFloorRow(2), makeFloorRow(3)] },
        { name: 'Set 2 — Response', rows: [makeFloorRow(4), makeFloorRow(5)] },
      ],
      { includeCues: false, includeNotes: false },
    )
    expect(pages).toHaveLength(2)
    expect(pages[0]?.setName).toBe('Set 1 — Opening')
    expect(pages[0]?.totalPagesInSet).toBe(1)
    expect(pages[1]?.setName).toBe('Set 2 — Response')
    expect(pages[1]?.totalPagesInSet).toBe(1)
  })
})

describe('Slice E3: Single Chart & Setlist Booklet preparation (canonical key/capo parity)', () => {
  it('prepares Single Transposed Chart with guitar capo shapes, piano capo suppression, and zero source mutation', () => {
    const rawSource =
      '{title: Grace Alone}\n{artist: Traditional}\n{copyright: Public Domain}\n{key: G}\n{tempo: 76 bpm}\n{time: 6/8}\n{duration: 4:30}\n{start_of_verse: Verse 1}\n[G]Every [C]note [D/F#]rises\n{end_of_verse}'
    const song = makeSong('s-1', 'Grace Alone')
    const arr = makeArrangement('a-1', 's-1', 'Acoustic', rawSource)

    const guitarPrepared = prepareSingleChartPrint({
      song,
      arrangement: arr,
      showArrangementName: true,
      instrument: 'guitar',
      sessionKey: 'A',
      sessionSemitones: 0,
      sessionCapo: 2,
      display: 'chordsAndLyrics',
    })

    expect(guitarPrepared.soundingKeyLabel).toBe('A')
    expect(guitarPrepared.effectiveCapo).toBe(2)
    expect(guitarPrepared.shapeKeyLabel).toBe('G')
    expect(guitarPrepared.tempo).toBe('76')
    expect(guitarPrepared.tempoIsBpm).toBe(true)
    expect(guitarPrepared.time).toBe('6/8')
    expect(guitarPrepared.durationLabel).toBe('4:30')
    expect(guitarPrepared.copyright).toBe('Public Domain')
    expect(arr.source).toBe(rawSource)

    // Piano hides capo and suppresses capo shifting (MUS-07)
    const pianoPrepared = prepareSingleChartPrint({
      song,
      arrangement: arr,
      showArrangementName: false,
      instrument: 'piano',
      sessionKey: 'A',
      sessionSemitones: 0,
      sessionCapo: 2,
      display: 'chordsAndLyrics',
    })
    expect(pianoPrepared.capoApplicable).toBe(false)
    expect(pianoPrepared.effectiveCapo).toBe(0)
    expect(pianoPrepared.shapeKeyLabel).toBeNull()
    expect(pianoPrepared.arrangementName).toBeNull()
  })

  it('keeps Stage Floor Sheet effective keys identical to Booklet TOC and chart pages across overrides, mode mismatch, keyless, archived, and missing entries', () => {
    const entries: ResolvedSetlistEntry[] = [
      makeResolvedEntry(1, { status: 'missing', title: 'Removed Hymn' }),
      makeResolvedEntry(2, {
        title: 'Keyed Override',
        source: '{key: G}\n{tempo: 72}\n{duration: 4:00}\n[G]Line [D]one',
        keyOverride: 'Bb',
        capoOverride: 3,
        notes: 'Lead softly',
      }),
      makeResolvedEntry(3, {
        title: 'Mode Mismatch',
        source: '{key: Am}\n{tempo: Slowly}\n[Am]Minor [F]verse',
        keyOverride: 'C',
        capoOverride: 2,
        status: 'archived',
      }),
      makeResolvedEntry(4, {
        title: 'Keyless Chart',
        source: '{tempo: 90}\n{duration: 3:30}\n[C]No key directive',
        keyOverride: 'D',
        capoOverride: 2,
      }),
      makeResolvedEntry(5, {
        title: 'Enharmonic Zero-Shift',
        source: '{key: Gb}\n[Gb]Flat [Db]tonic',
        keyOverride: 'F#',
        arrangementName: 'Acoustic',
        siblingCount: 2,
      }),
    ]

    const cache = createChartParseCache()
    const floorGuitar = prepareSetlistFloorRows(entries, 'guitar', 'Removed arrangement', cache)
    const bookletGuitar = prepareSetlistBooklet(entries, {
      instrument: 'guitar',
      display: 'chordsAndLyrics',
      fallbackArrangementName: 'Removed arrangement',
      cache,
    })

    expect(bookletGuitar.missingCount).toBe(1)
    expect(bookletGuitar.tocRows).toHaveLength(5)
    expect(bookletGuitar.chartPages).toHaveLength(4)
    // Entry #1 was missing, so filtered chartPages[0] keeps original position 2 (and chartIndex 0 => no leading break).
    expect(bookletGuitar.chartPages[0]?.position).toBe(2)
    expect(bookletGuitar.chartPages[0]?.totalEntries).toBe(5)

    for (let i = 0; i < entries.length; i += 1) {
      expect(floorGuitar[i]?.effectiveKey).toBe(bookletGuitar.tocRows[i]?.effectiveKey)
      expect(floorGuitar[i]?.effectiveCapo).toBe(bookletGuitar.tocRows[i]?.effectiveCapo)
      expect(floorGuitar[i]?.shapeKey).toBe(bookletGuitar.tocRows[i]?.shapeKey)
    }

    // Keyed override: Bb with Capo 3 -> G shapes; single-arrangement TOC omits redundant name
    expect(bookletGuitar.tocRows[1]?.effectiveKey).toBe('Bb')
    expect(bookletGuitar.tocRows[1]?.shapeKey).toBe('G')
    expect(bookletGuitar.tocRows[1]?.arrangementName).toBeNull()
    expect(bookletGuitar.chartPages[0]?.soundingKeyLabel).toBe('Bb')
    expect(bookletGuitar.chartPages[0]?.shapeKeyLabel).toBe('G')
    expect(bookletGuitar.chartPages[0]?.arrangementName).toBeNull()

    // Mode mismatch (Am chart with C major override): preserves minor mode -> Cm, Capo 2 -> Bbm shapes
    expect(bookletGuitar.tocRows[2]?.effectiveKey).toBe('Cm')
    expect(bookletGuitar.tocRows[2]?.tempo).toBe('Slowly')
    expect(bookletGuitar.tocRows[2]?.tempoIsBpm).toBe(false)
    expect(bookletGuitar.chartPages[1]?.soundingKeyLabel).toBe('Cm')
    expect(bookletGuitar.chartPages[1]?.status).toBe('archived')

    // Keyless chart ignores keyOverride, keeps guitar capo 2
    expect(bookletGuitar.tocRows[3]?.effectiveKey).toBeNull()
    expect(bookletGuitar.tocRows[3]?.effectiveCapo).toBe(2)
    expect(bookletGuitar.tocRows[3]?.shapeKey).toBeNull()

    // Enharmonic zero-shift ({key: Gb} + override F#): Floor, TOC, and chart page all resolve Gb;
    // multi-arrangement entry preserves arrangementName in both TOC and chart page.
    expect(floorGuitar[4]?.effectiveKey).toBe('Gb')
    expect(bookletGuitar.tocRows[4]?.effectiveKey).toBe('Gb')
    expect(bookletGuitar.chartPages[3]?.soundingKeyLabel).toBe('Gb')
    expect(bookletGuitar.tocRows[4]?.arrangementName).toBe('Acoustic')
    expect(bookletGuitar.chartPages[3]?.arrangementName).toBe('Acoustic')
    expect(bookletGuitar.tocRows[0]?.arrangementName).toBe('Standard')

    // Truthful partial duration summary (2 of 5 timed = 7:30)
    expect(formatSetlistRuntimeSummary(bookletGuitar.durationSummary)).toBe(
      '7:30 (2 of 5 songs timed)',
    )

    // Piano suppresses capo across all rows
    const floorPiano = prepareSetlistFloorRows(entries, 'piano', 'Removed arrangement', cache)
    expect(floorPiano.every((r) => r.effectiveCapo === 0 && r.shapeKey === null)).toBe(true)
  })
})

describe('Slice E3: key summaries, document titles, query parsing & print.css contract', () => {
  it('formats key summaries and PDF document titles cleanly including keyless + capo', () => {
    expect(formatPrintKeySummary('G', 0, null)).toBe('G')
    expect(formatPrintKeySummary('Bb', 3, 'G')).toBe('Bb · Capo 3 (G)')
    expect(formatPrintKeySummary(null, 2, null)).toBe('Capo 2')
    expect(formatPrintKeySummary(null, 0, null)).toBeNull()

    expect(buildSinglePrintTitle('Grace Alone', 'A', 2)).toBe(
      'Grace Alone (A · Capo 2) · Alabaster Notes',
    )
    expect(buildSinglePrintTitle('Grace Alone', null, 2)).toBe(
      'Grace Alone (Capo 2) · Alabaster Notes',
    )
    expect(buildSinglePrintTitle('Grace Alone', null, 0)).toBe('Grace Alone · Alabaster Notes')
    expect(buildSetlistPrintTitle('Sunday Morning', 'floor')).toBe(
      'Sunday Morning — Stage Floor Sheet · Alabaster Notes',
    )
    expect(buildSetlistPrintTitle('Sunday Morning', 'booklet')).toBe(
      'Sunday Morning — Chart Booklet · Alabaster Notes',
    )
  })

  it('validates print URL query params and round-trips Safari handoff options safely', () => {
    expect(parseSetlistPrintMode({ mode: 'booklet' })).toBe('booklet')
    expect(parseSetlistPrintMode({ mode: 'invalid' })).toBe('floor')
    expect(
      parseSinglePrintQuery({
        arrangement: 'arr-1',
        key: 'F#m',
        shift: '2',
        capo: '4',
        instrument: 'piano',
        show: 'lyricsOnly',
        columns: '2',
        size: 'compact',
      }),
    ).toEqual({
      arrangementId: 'arr-1',
      key: 'F#m',
      shift: 2,
      capo: 4,
      instrument: 'piano',
      notation: null,
      display: 'lyricsOnly',
      columns: 2,
      size: 'compact',
    })
    expect(
      parseSinglePrintQuery({
        key: 'NOT_A_KEY',
        shift: '99',
        capo: '99',
        instrument: 'drums',
        notation: 'unknown',
        show: 'other',
        columns: '3',
        size: 'huge',
      }),
    ).toEqual({
      arrangementId: null,
      key: null,
      shift: 0,
      capo: null,
      instrument: null,
      notation: null,
      display: 'chordsAndLyrics',
      columns: 1,
      size: 'standard',
    })

    const singleQuery = buildSinglePrintQuery({
      arrangementId: 'arr-1',
      key: 'A',
      shift: 0,
      capo: 2,
      instrument: 'guitar',
      notation: 'nashville',
      display: 'lyricsOnly',
      columns: 2,
      size: 'large',
    })
    expect(parseSinglePrintQuery(singleQuery)).toEqual({
      arrangementId: 'arr-1',
      key: 'A',
      shift: 0,
      capo: 2,
      instrument: 'guitar',
      notation: 'nashville',
      display: 'lyricsOnly',
      columns: 2,
      size: 'large',
    })

    const explicitEnglishSingle = buildSinglePrintQuery({
      arrangementId: null,
      key: null,
      shift: 0,
      capo: null,
      instrument: 'guitar',
      notation: 'english',
      display: 'chordsAndLyrics',
      columns: 1,
      size: 'standard',
    })
    expect(explicitEnglishSingle.notation).toBe('english')
    expect(parseSinglePrintQuery(explicitEnglishSingle).notation).toBe('english')

    const explicitEnglishSetlist = buildSetlistPrintQuery({
      mode: 'floor',
      instrument: 'guitar',
      notation: 'english',
      display: 'chordsAndLyrics',
      columns: 1,
      size: 'standard',
      includeToc: true,
      showTiming: true,
      showCues: true,
      showNotes: true,
    })
    expect(explicitEnglishSetlist.notation).toBe('english')
    expect(parseSetlistPrintQuery(explicitEnglishSetlist).notation).toBe('english')

    const setlistQuery = buildSetlistPrintQuery({
      mode: 'booklet',
      instrument: 'piano',
      notation: 'solfege',
      display: 'lyricsOnly',
      columns: 2,
      size: 'compact',
      includeToc: false,
      showTiming: true,
      showCues: true,
      showNotes: true,
    })
    expect(parseSetlistPrintQuery(setlistQuery)).toEqual({
      mode: 'booklet',
      instrument: 'piano',
      notation: 'solfege',
      display: 'lyricsOnly',
      columns: 2,
      size: 'compact',
      includeToc: false,
      showTiming: true,
      showCues: true,
      showNotes: true,
    })

    const floorQuery = buildSetlistPrintQuery({
      mode: 'floor',
      instrument: 'guitar',
      display: 'chordsAndLyrics',
      columns: 1,
      size: 'standard',
      includeToc: true,
      showTiming: false,
      showCues: false,
      showNotes: false,
    })
    expect(parseSetlistPrintQuery(floorQuery)).toEqual({
      mode: 'floor',
      instrument: 'guitar',
      notation: null,
      display: 'chordsAndLyrics',
      columns: 1,
      size: 'standard',
      includeToc: true,
      showTiming: false,
      showCues: false,
      showNotes: false,
    })

    expect(parseSinglePrintQuery({ shift: '-2' }).shift).toBe(10)
    expect(toIosSafariHref('https://alabaster-notes.example/songs/1/print?key=A')).toBe(
      'x-safari-https://alabaster-notes.example/songs/1/print?key=A',
    )
    expect(toIosSafariHref('http://localhost:5173/songs/1/print')).toBe(
      'http://localhost:5173/songs/1/print',
    )

    const fakeStandaloneIos = {
      navigator: {
        standalone: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
        maxTouchPoints: 5,
      },
      matchMedia: () => ({ matches: true }),
    } as unknown as Window
    const fakeStandaloneIpad = {
      navigator: {
        standalone: true,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        maxTouchPoints: 5,
      },
      matchMedia: () => ({ matches: true }),
    } as unknown as Window
    const fakeMacDockPwa = {
      navigator: {
        standalone: false,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        maxTouchPoints: 0,
      },
      matchMedia: () => ({ matches: true }),
    } as unknown as Window
    const fakeSafariIos = {
      navigator: {
        standalone: false,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
        maxTouchPoints: 5,
      },
      matchMedia: () => ({ matches: false }),
    } as unknown as Window
    expect(isIosStandalonePwa(fakeStandaloneIos)).toBe(true)
    expect(isIosStandalonePwa(fakeStandaloneIpad)).toBe(true)
    expect(isIosStandalonePwa(fakeMacDockPwa)).toBe(false)
    expect(isIosStandalonePwa(fakeSafariIos)).toBe(false)
  })

  it('packs 2-column chart spreads across balanced 1-page and sequential multi-page spreads without splitting sections', () => {
    const chordLine = (text: string, chord = 'G') => ({
      kind: 'lyrics',
      items: [{ kind: 'unit' as const, segments: [{ text, mark: { text: chord } }] }],
    })
    const lyricOnlyLine = (text: string) => ({
      kind: 'lyrics',
      items: [{ kind: 'unit' as const, segments: [{ text, mark: null }] }],
    })
    const makeBlock = (label: string, lineCount: number, withChords = true) => ({
      kind: 'verse' as string | null,
      label: label as string | null,
      lines: Array.from({ length: lineCount }, (_, idx) =>
        withChords
          ? chordLine(`Line ${idx + 1} of ${label} sung together`)
          : lyricOnlyLine(`Line ${idx + 1} of ${label} sung together`),
      ),
    })

    // Typical 4-section song fits in 1 balanced 2-column spread
    const normalBlocks = [
      makeBlock('Verse 1', 4),
      makeBlock('Chorus', 4),
      makeBlock('Verse 2', 4),
      makeBlock('Bridge', 4),
    ]
    const normalSpreads = buildTwoColumnSpreads(normalBlocks, { textSize: 'standard' })
    expect(normalSpreads).toHaveLength(1)
    expect(normalSpreads[0]?.left.map((b) => b.label)).toEqual(['Verse 1', 'Chorus'])
    expect(normalSpreads[0]?.right.map((b) => b.label)).toEqual(['Verse 2', 'Bridge'])

    // Long 12-section worship chart (~50 chord lines, Battle Belongs scale) packs cleanly into 2
    // sequential spreads in Standard (left -> right -> page 2 left -> page 2 right) with zero lost blocks
    const longBlocks = [
      makeBlock('Intro', 1),
      makeBlock('Verse 1', 4),
      makeBlock('Verse 2', 4),
      makeBlock('Chorus 1', 6),
      makeBlock('Verse 3', 4),
      makeBlock('Verse 4', 4),
      makeBlock('Chorus 2', 6),
      makeBlock('Bridge', 12),
      makeBlock('Chorus 3', 6),
      makeBlock('Outro', 2),
    ]
    const longStandard = buildTwoColumnSpreads(longBlocks, {
      textSize: 'standard',
      hasCopyright: true,
    })
    expect(longStandard).toHaveLength(2)
    expect(
      longStandard.flatMap((spread) => [...spread.left, ...spread.right]).map((b) => b.label),
    ).toEqual(longBlocks.map((b) => b.label))
    expect(longStandard[0]?.left.length).toBeGreaterThan(0)
    expect(longStandard[0]?.right.length).toBeGreaterThan(0)
    expect(longStandard[1]?.left.length).toBeGreaterThan(0)
    expect(longStandard[1]?.right.length).toBeGreaterThan(0)

    // Lyrics-only lines take less vertical height than chord+lyric lines
    const chordBlockHeight = estimatePrintBlockHeightPt(makeBlock('Verse 1', 4, true), 'standard')
    const lyricBlockHeight = estimatePrintBlockHeightPt(makeBlock('Verse 1', 4, false), 'standard')
    expect(lyricBlockHeight).toBeLessThan(chordBlockHeight)

    // Headerless stanza-separated song splits across left & right columns at blank-line spacers
    const headerless = [
      {
        kind: null,
        label: null,
        lines: [
          chordLine('Stanza one line one'),
          chordLine('Stanza one line two'),
          { kind: 'spacer' },
          chordLine('Stanza two line one'),
          chordLine('Stanza two line two'),
        ],
      },
    ]
    const headerlessSpreads = buildTwoColumnSpreads(headerless, { textSize: 'standard' })
    expect(headerlessSpreads).toHaveLength(1)
    expect(headerlessSpreads[0]?.left).toHaveLength(1)
    expect(headerlessSpreads[0]?.right).toHaveLength(1)

    // Single-section song stays intact in left column; oversized single sections still terminate
    const single = buildTwoColumnSpreads([makeBlock('Solo', 30)], { textSize: 'large' })
    expect(single).toHaveLength(1)
    expect(single[0]?.left).toHaveLength(1)
    expect(single[0]?.right).toHaveLength(0)
  })

  it('enforces structural @media print rules in src/client/styles/print.css', () => {
    expect(PRINT_CSS).toContain('@layer theme, base, components, utilities;')
    expect(PRINT_CSS).toContain('@page {\n  margin: 12mm;\n}')
    expect(PRINT_CSS).not.toMatch(/@page\s*\{[^}]*\bsize:/i)
    expect(PRINT_CSS).toContain('@media print {')
    expect(PRINT_CSS).toContain("[data-print-size='compact'] [data-testid='chart']")
    expect(PRINT_CSS).toContain("[data-print-size='large'] [data-testid='chart']")
    expect(PRINT_CSS).toContain(
      '.print-chart-spread {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));',
    )
    expect(PRINT_CSS).toContain(
      '.print-chart-spread {\n    display: grid !important;\n    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;',
    )
    // CSS multi-column `column-count` breaks inside iOS WebKit paginated print; must stay absent.
    expect(PRINT_CSS).not.toContain('column-count:')
    expect(PRINT_CSS).toContain(
      '.print-page-break {\n    break-before: page;\n    page-break-before: always;\n  }',
    )
    expect(PRINT_CSS).toContain('break-inside: avoid;')
    expect(PRINT_CSS).toContain("[data-testid='perf-timing-strip']")
    expect(PRINT_CSS).toContain("[data-testid='wake-lock-banner']")
    expect(PRINT_CSS).not.toContain('color-mix(')
  })
})
