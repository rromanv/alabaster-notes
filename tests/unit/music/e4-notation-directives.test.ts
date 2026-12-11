import { describe, expect, it } from 'vitest'

import {
  BACKUP_PREFERENCE_KEYS,
  PREFERENCE_DEFAULTS,
  PREFERENCE_SCHEMAS,
} from '@/db/library/preferences'
import { readSections } from '@/editor/sections'
import { chartProblems } from '@/editor/source/lint'
import { blocksText, project } from '@/editor/visual/project'
import { convert } from '@/import/convert'
import { detectFormat, normalizeOnSongKeyValue } from '@/import/detect'
import { buildSongMap } from '@/library/section-map'
import {
  analyzeChordForCustom,
  extractChordDefinitions,
  formatKeyInNotation,
  guitar,
  layoutChart,
  parseChart,
  parseDefineDirective,
  parseKey,
  type ChartLayout,
  type NotationSystem,
} from '@/music'
import { formatKeyLabelInNotation, normalizeSolfegeKey } from '@/music/light'
import { buildNextUpInfo } from '@/performance/next-up'
import { buildTwoColumnSpreads, estimatePrintBlockHeightPt } from '@/print/layout'

import { shownChords } from './support'

function allChords(source: string, notation: NotationSystem, capo = 0): string[] {
  return shownChords(layoutChart(parseChart(source), { notation, capo }))
}

function layoutOf(source: string, notation: NotationSystem = 'english', capo = 0): ChartLayout {
  return layoutChart(parseChart(source), { notation, capo })
}

const MAJOR_KEYS_12 = [
  ['C', ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim']],
  ['Db', ['Db', 'Ebm', 'Fm', 'Gb', 'Ab', 'Bbm', 'Cdim']],
  ['D', ['D', 'Em', 'F#m', 'G', 'A', 'Bm', 'C#dim']],
  ['Eb', ['Eb', 'Fm', 'Gm', 'Ab', 'Bb', 'Cm', 'Ddim']],
  ['E', ['E', 'F#m', 'G#m', 'A', 'B', 'C#m', 'D#dim']],
  ['F', ['F', 'Gm', 'Am', 'Bb', 'C', 'Dm', 'Edim']],
  ['F#', ['F#', 'G#m', 'A#m', 'B', 'C#', 'D#m', 'E#dim']],
  ['Gb', ['Gb', 'Abm', 'Bbm', 'Cb', 'Db', 'Ebm', 'Fdim']],
  ['G', ['G', 'Am', 'Bm', 'C', 'D', 'Em', 'F#dim']],
  ['Ab', ['Ab', 'Bbm', 'Cm', 'Db', 'Eb', 'Fm', 'Gdim']],
  ['A', ['A', 'Bm', 'C#m', 'D', 'E', 'F#m', 'G#dim']],
  ['Bb', ['Bb', 'Cm', 'Dm', 'Eb', 'F', 'Gm', 'Adim']],
  ['B', ['B', 'C#m', 'D#m', 'E', 'F#', 'G#m', 'A#dim']],
] as const

const MINOR_KEYS_12 = [
  ['Am', ['Am', 'Bdim', 'C', 'Dm', 'Em', 'E7', 'F', 'G', 'G#dim']],
  ['Bbm', ['Bbm', 'Cdim', 'Db', 'Ebm', 'Fm', 'F7', 'Gb', 'Ab', 'Adim']],
  ['Bm', ['Bm', 'C#dim', 'D', 'Em', 'F#m', 'F#7', 'G', 'A', 'A#dim']],
  ['Cm', ['Cm', 'Ddim', 'Eb', 'Fm', 'Gm', 'G7', 'Ab', 'Bb', 'Bdim']],
  ['C#m', ['C#m', 'D#dim', 'E', 'F#m', 'G#m', 'G#7', 'A', 'B', 'B#dim']],
  ['Dm', ['Dm', 'Edim', 'F', 'Gm', 'Am', 'A7', 'Bb', 'C', 'C#dim']],
  ['Ebm', ['Ebm', 'Fdim', 'Gb', 'Abm', 'Bbm', 'Bb7', 'Cb', 'Db', 'Ddim']],
  ['Em', ['Em', 'F#dim', 'G', 'Am', 'Bm', 'B7', 'C', 'D', 'D#dim']],
  ['Fm', ['Fm', 'Gdim', 'Ab', 'Bbm', 'Cm', 'C7', 'Db', 'Eb', 'Edim']],
  ['F#m', ['F#m', 'G#dim', 'A', 'Bm', 'C#m', 'C#7', 'D', 'E', 'E#dim']],
  ['Gm', ['Gm', 'Adim', 'Bb', 'Cm', 'Dm', 'D7', 'Eb', 'F', 'F#dim']],
  ['G#m', ['G#m', 'A#dim', 'B', 'C#m', 'D#m', 'D#7', 'E', 'F#', 'Gdim']],
] as const

describe('Slice E4: display notation systems across all 12 major and minor keys (MUS-10)', () => {
  it.each(MAJOR_KEYS_12)(
    'converts diatonic chords cleanly in major key %s for Nashville and Roman',
    (key, chords) => {
      const source = `{key: ${key}}\n${chords.map((c) => `[${c}]x`).join(' ')}`
      expect(allChords(source, 'nashville')).toEqual(['1', '2m', '3m', '4', '5', '6m', '7dim'])
      expect(allChords(source, 'roman')).toEqual(['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'])
    },
  )

  it.each(MINOR_KEYS_12)(
    'converts tonic-centered minor chords cleanly in minor key %s for Nashville and Roman',
    (key, chords) => {
      const source = `{key: ${key}}\n${chords.map((c) => `[${c}]x`).join(' ')}`
      expect(allChords(source, 'nashville')).toEqual([
        '1m',
        '2dim',
        'b3',
        '4m',
        '5m',
        '5⁷',
        'b6',
        'b7',
        '7dim',
      ])
      expect(allChords(source, 'roman')).toEqual([
        'i',
        'ii°',
        'bIII',
        'iv',
        'v',
        'V7',
        'bVI',
        'bVII',
        'vii°',
      ])
    },
  )

  it('converts English, Solfège, German, Nashville, and Roman with slash bass, extensions, enharmonics, and capo', () => {
    const source = '{key: G}\n[G]a [D/F#]b [D7/F#]c [D13/F#]d [Cadd9/E]e [C6/9]f [Bm7]g [Bb/F]h'
    expect(allChords(source, 'english')).toEqual([
      'G',
      'D/F#',
      'D7/F#',
      'D13/F#',
      'Cadd9/E',
      'C6/9',
      'Bm7',
      'Bb/F',
    ])
    expect(allChords(source, 'solfege')).toEqual([
      'Sol',
      'Re/Fa#',
      'Re7/Fa#',
      'Re13/Fa#',
      'Doadd9/Mi',
      'Do6/9',
      'Sim7',
      'Sib/Fa',
    ])
    expect(allChords(source, 'german')).toEqual([
      'G',
      'D/F#',
      'D7/F#',
      'D13/F#',
      'Cadd9/E',
      'C6/9',
      'Hm7',
      'B/F',
    ])
    expect(allChords(source, 'nashville')).toEqual([
      '1',
      '5/7',
      '5⁷/7',
      '5¹³/7',
      '4add9/6',
      '4⁶/⁹',
      '3m7',
      'b3/b7',
    ])
    expect(allChords(source, 'roman')).toEqual([
      'I',
      'V/7',
      'V⁷/7',
      'V¹³/7',
      'IVadd⁹/6',
      'IV6/9',
      'iii7',
      'bIII/b7',
    ])

    // Enharmonic diatonic spelling & chromatic minor third (`C#` in Am → `3` / `III`, `B` in Gb → `4` / `IV`)
    expect(allChords('{key: Gb}\n[B]a [Cb]b', 'nashville')).toEqual(['4', '4'])
    expect(allChords('{key: Am}\n[C#]a [F#m7b5]b [Caug]c [G#dim7]d', 'roman')).toEqual([
      'III',
      'viø7',
      'bIII+',
      'vii°7',
    ])

    // Capo shifts pitch-name systems (`english`/`solfege`/`german`) but scale degrees stay invariant
    expect(allChords('{key: G}\n[G]a [C]b [D/F#]c', 'solfege', 2)).toEqual(['Fa', 'Sib', 'Do/Mi'])
    expect(allChords('{key: G}\n[G]a [C]b [D/F#]c', 'nashville', 2)).toEqual(['1', '4', '5/7'])
    expect(allChords('{key: G}\n[G]a [C]b [D/F#]c', 'roman', 2)).toEqual(['I', 'IV', 'V/7'])

    // Key badge formatting across systems (key-relative systems retain tonic letter)
    const keyBbMinor = parseKey('Bbm')?.key
    const keyBMajor = parseKey('B')?.key
    if (keyBbMinor === undefined || keyBMajor === undefined) {
      throw new Error('Expected valid keys')
    }
    expect(formatKeyInNotation(keyBbMinor, 'solfege')).toBe('Sibm')
    expect(formatKeyInNotation(keyBbMinor, 'german')).toBe('Bm')
    expect(formatKeyInNotation(keyBMajor, 'german')).toBe('H')
    expect(formatKeyInNotation(keyBMajor, 'nashville')).toBe('B')
    expect(formatKeyLabelInNotation('F#m', 'solfege')).toBe('Fa#m')
    expect(formatKeyLabelInNotation('Bm', 'german')).toBe('Hm')
  })

  it('explicitly handles keyless charts, unrecognized Roman qualities, and non-chord/solfège tokens', () => {
    const keyless = layoutOf('[G]Grace [C]alone', 'nashville')
    expect(shownChords(keyless)).toEqual(['G', 'C'])
    expect(keyless.notices).toContain('notationNeedsKey')

    const unknownQuality = layoutOf('{key: G}\n[G]a [Dom]b', 'roman')
    expect(shownChords(unknownQuality)).toEqual(['I', 'Dom'])
    expect(unknownQuality.notices).toContain('notationUnsupportedQuality')

    const solfegeSource = layoutOf(
      '{title: Solfeo}\n[Do]Santo [Sol]es [Lam]el [Fa]Señor',
      'nashville',
    )
    expect(solfegeSource.notices).toContain('keptAsWritten')
  })
})

describe('Slice E4: Solfège key import normalization', () => {
  it('normalizes Solfège keys (symbolic and Spanish words) and rejects non-key words', () => {
    expect(normalizeSolfegeKey('Sol')).toBe('G')
    expect(normalizeSolfegeKey('Lam')).toBe('Am')
    expect(normalizeSolfegeKey('La menor')).toBe('Am')
    expect(normalizeSolfegeKey('Re mayor')).toBe('D')
    expect(normalizeSolfegeKey('Si bemol')).toBe('Bb')
    expect(normalizeSolfegeKey('Si♭m')).toBe('Bbm')
    expect(normalizeSolfegeKey('Fa sostenido menor')).toBe('F#m')
    expect(normalizeSolfegeKey('Do#m')).toBe('C#m')
    expect(normalizeSolfegeKey('ReM')).toBe('D')
    expect(normalizeSolfegeKey('Solitude')).toBeNull()
    expect(normalizeSolfegeKey('Dominant')).toBeNull()
    expect(normalizeSolfegeKey('of my heart')).toBeNull()
  })

  it('normalizes OnSong Key: headers and ChordPro {key}/{meta: key} directives transparently', () => {
    expect(normalizeOnSongKeyValue('[Sol]')).toBe('G')
    expect(normalizeOnSongKeyValue('Lam')).toBe('Am')

    const onsong = 'Title: Mi Canción\nKey: [Si bemol]\n\n[Bb]Alabanza'
    expect(detectFormat(onsong, null)).toBe('onsong')
    const onsongRes = convert(onsong, 'onsong')
    expect(onsongRes.source).toContain('{key: Bb}')
    expect(onsongRes.flags.some((f) => f.code === 'keyNormalized')).toBe(true)

    const chordpro =
      '{title: Mi Canción}\r\n{key: Fa sostenido menor}\r\n{meta: key Lam}\r\n[F#m]Hola'
    const cpRes = convert(chordpro, 'chordpro')
    expect(cpRes.source).toBe('{title: Mi Canción}\r\n{key: F#m}\r\n{meta: key Am}\r\n[F#m]Hola')
    expect(cpRes.flags.filter((f) => f.code === 'keyNormalized')).toHaveLength(2)

    // English ChordPro remains byte-for-byte untouched with zero keyNormalized flags
    const englishCp = '\uFEFF{title: Pure}\r\n{key: G}\r\n[G]Amen'
    const untouched = convert(englishCp, 'chordpro')
    expect(untouched.source).toBe(englishCp)
    expect(untouched.flags).toEqual([])
  })
})

describe('Slice E4: {define}, {chorus}, setup banner & {soh}…{eoh} directives (EDT-11)', () => {
  it('parses standard, SongBook positional, and selector-scoped {define} shapes and integrates with guitar.diagram', () => {
    const standard = parseDefineDirective('Cadd9 base-fret 1 frets x 3 2 0 3 3 fingers 0 2 1 0 3 4')
    expect(standard.ok).toBe(true)
    if (standard.ok) {
      expect(standard.definition.frets).toEqual([-1, 3, 2, 0, 3, 3])
      expect(standard.definition.baseFret).toBe(1)
    }

    const barre = parseDefineDirective('Gmaj7 base-fret 3 frets 1 3 2 2 1 1')
    expect(barre.ok).toBe(true)
    if (barre.ok) {
      expect(barre.definition.frets).toEqual([3, 5, 4, 4, 3, 3])
      expect(barre.definition.baseFret).toBe(3)
    }

    // base-fret 0 normalizes to 1; SongBook positional form works; out-of-bounds 5-row span rejected
    const songbook = parseDefineDirective('D 0 X 0 0 2 3 2')
    expect(songbook.ok).toBe(true)
    if (songbook.ok) expect(songbook.definition.frets).toEqual([-1, 0, 0, 2, 3, 2])
    expect(parseDefineDirective('Bad base-fret 1 frets 0 0 0 0 0 7').ok).toBe(false)
    expect(parseDefineDirective('Uke frets 0 0 0 3').ok).toBe(false)

    // Selector scoping + later override + enharmonic/quality matching + Source lint warning
    const src = [
      '{key: G}',
      '{define: GM7 base-fret 1 frets 3 x 4 4 3 x}',
      '{define-guitar: G base-fret 1 frets 3 2 0 0 3 3}',
      '{define-ukulele: C frets 0 0 0 3}',
      '{define: Broken frets 1 2}',
      '[G]a [Gmaj7]b',
    ].join('\n')
    const parsed = parseChart(src)
    const { definitions, invalid } = extractChordDefinitions(parsed)
    expect(definitions).toHaveLength(2)
    expect(invalid).toHaveLength(1)
    expect(chartProblems(parsed).some((p) => p.code === 'invalidDefine')).toBe(true)

    const gSymbol = analyzeChordForCustom('G', definitions)
    const gmaj7Symbol = analyzeChordForCustom('Gmaj7', definitions)
    expect(gSymbol.kind).toBe('chord')
    expect(gmaj7Symbol.kind).toBe('chord')
    if (gSymbol.kind === 'chord' && gmaj7Symbol.kind === 'chord') {
      const gDiag = guitar.diagram(gSymbol, { capo: 0, regionKey: null, customChords: definitions })
      expect(gDiag).toMatchObject({ status: 'ok', source: 'custom', frets: [3, 2, 0, 0, 3, 3] })
      const maj7Diag = guitar.diagram(gmaj7Symbol, {
        capo: 0,
        regionKey: null,
        customChords: definitions,
      })
      expect(maj7Diag).toMatchObject({
        status: 'ok',
        source: 'custom',
        frets: [3, -1, 4, 4, 3, -1],
      })
    }
  })

  it('expands standalone {chorus} recalls with transpose/notation and preserves safety guards', () => {
    const src = [
      '{key: G}',
      '{start_of_chorus: Chorus}',
      '[C]Every note a [G]fragrant offering',
      '{end_of_chorus}',
      '{start_of_verse: Verse 1}',
      '[G]Verse line',
      '{chorus}',
      '{end_of_verse}',
      '{chorus: Final Chorus}',
    ].join('\n')
    const layout = layoutChart(parseChart(src), { notation: 'nashville' })
    const recalled = layout.blocks.filter((b) => b.recalled === true)
    expect(recalled).toHaveLength(1)
    expect(recalled[0]?.label).toBe('Final Chorus')
    // Chorus inside Verse stays a stub so Verse is never split into duplicate cards
    const verse = layout.blocks.find((b) => b.kind === 'verse')
    expect(verse?.lines.some((l) => l.kind === 'chorusRecall')).toBe(true)
    // SongMap includes the recalled chorus chip
    expect(buildSongMap(layout.blocks).map((e) => e.label)).toEqual([
      'Chorus',
      'Verse 1',
      'Final Chorus',
    ])

    // Cap at 32 recalls to prevent quadratic blowup
    const many = `{start_of_chorus}\n[G]Line\n{end_of_chorus}\n${'{chorus}\n'.repeat(40)}`
    const capped = layoutChart(parseChart(many), {})
    expect(capped.blocks.filter((b) => b.recalled === true)).toHaveLength(32)
  })

  it('groups pre-lyric comments into a setup banner without stealing section headings or {start_of_setup}', () => {
    const src = [
      '{title: Morning Song}',
      '{key: G}',
      '{c: Capo 2, warm acoustic pad}',
      '{ci: Gentle build}',
      '{c: Verse 1}',
      '[G]Awake my soul',
      '{start_of_setup: Stage Setup}',
      '[C]Check tuning',
      '{end_of_setup}',
    ].join('\n')
    const layout = layoutChart(parseChart(src), {})
    const setupBlock = layout.blocks[0]
    expect(setupBlock?.setup).toBe(true)
    expect(setupBlock?.kind).toBeNull()
    expect(setupBlock?.lines).toHaveLength(2)
    // Setup banner is omitted from SongMap, while Verse 1 and Stage Setup remain present
    expect(buildSongMap(layout.blocks).map((e) => e.label)).toEqual(['Verse 1', 'Stage Setup'])
  })

  it('supports standalone top-level/nested {soh}…{eoh}, hex-color stripping, and inline SongBook pairs', () => {
    const src = [
      '{key: G}',
      '{soh: Alto}',
      '[G]Ooh [C]ah',
      '{eoh}',
      '{start_of_chorus}',
      '[G]Sing [C]hallelujah',
      '{soh: BGVs}',
      '[D]Holy, [Em]holy',
      '{eoh}',
      '[G]Sing {soh}(Louder){eoh} {soh #00FF00}now{eoh} {soh-Female}(Soft){eoh-Female}',
      '{end_of_chorus}',
      '{soh #00FF00}',
      '[G]Color stripped label',
      '{eoh}',
    ].join('\n')
    const parsed = parseChart(src)
    expect(parsed.issues).toEqual([])
    expect(parsed.sections.map((s) => [s.kind, s.label])).toEqual([
      ['harmony', 'Alto'],
      ['chorus', null],
      ['harmony', null],
    ])
    const layout = layoutChart(parsed, { notation: 'nashville' })
    const chorusBlock = layout.blocks.find((b) => b.kind === 'chorus')
    const nestedCue = chorusBlock?.lines.find((l) => l.kind === 'vocalCue')
    expect(nestedCue).toBeDefined()
    if (nestedCue?.kind === 'vocalCue') {
      expect(nestedCue.label).toBe('BGVs')
      expect(nestedCue.lines).toHaveLength(1)
    }
    // Inline SongBook `{soh}(Louder){eoh}` produces highlighted lyric segments without splitting sections
    const inlineLyric = chorusBlock?.lines.find(
      (l) =>
        l.kind === 'lyrics' &&
        l.items.some((item) => item.kind === 'unit' && item.segments.some((s) => s.highlighted)),
    )
    expect(inlineLyric).toBeDefined()

    // Stray `{eoh}` inside a verse emits sectionMismatch without closing the verse; unclosed nested `{soh}` flushes lyrics
    const unclosed = parseChart('{start_of_verse}\n[G]One\n{soh: Cue}\n[C]Two\n{end_of_verse}')
    expect(unclosed.issues.some((i) => i.code === 'sectionMismatch')).toBe(true)
    const unclosedLayout = layoutChart(unclosed, {})
    expect(JSON.stringify(unclosedLayout.blocks)).toContain('Two')

    const strayEoh = parseChart('{start_of_verse}\n[G]One\n{eoh}\n[C]Two\n{end_of_verse}')
    expect(strayEoh.sections).toHaveLength(1)
    expect(strayEoh.sections[0]?.endLine).toBe(4)
  })

  it('round-trips all E4 directives byte-for-byte in Visual projection with hasCustom === false', () => {
    const src = [
      '{title: Round Trip}',
      '{key: G}',
      '{define: Cadd9 base-fret 1 frets x 3 2 0 3 3}',
      '{c: Acoustic intro}',
      '',
      '{soh: Intro Vocals}',
      '[G]Ooh',
      '{eoh}',
      '{start_of_chorus}',
      '[G]Praise [Cadd9]Him',
      '{soh: BGVs}',
      '[D]Forever',
      '{eoh}',
      '{end_of_chorus}',
      '{chorus}',
    ].join('\n')
    const projected = project(src)
    expect(projected).not.toBeNull()
    if (projected === null) throw new Error('Expected projection')
    expect(projected.hasCustom).toBe(false)
    expect(blocksText(projected)).toBe(src)
    expect(readSections(src).malformed).toBe(false)
  })

  it('validates notation preference, Next-Up key formatting, and print block height estimation', () => {
    expect(PREFERENCE_DEFAULTS.notation).toBe('english')
    expect(PREFERENCE_SCHEMAS.notation.safeParse('nashville').success).toBe(true)
    expect(PREFERENCE_SCHEMAS.notation.safeParse('invalid').success).toBe(false)
    expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('notation')).toBe(true)

    const nextUp = buildNextUpInfo(
      {
        entry: {
          id: 'e1',
          libraryId: 'lib1',
          setlistId: 's1',
          arrangementId: 'a1',
          position: 1,
          keyOverride: 'Bb',
          capoOverride: 0,
          notes: null,
          songTitle: 'Song',
          arrangementName: 'Original',
          deletedAt: null,
          revision: 1,
          updatedAt: 1,
        },
        song: {
          id: 'song1',
          libraryId: 'lib1',
          title: 'Song',
          titleSort: 'song',
          alternateTitle: null,
          language: 'en',
          isFavorite: 0,
          isDraft: 0,
          isArchived: 0,
          notes: null,
          sourceReference: null,
          deletedAt: null,
          revision: 1,
          updatedAt: 1,
        },
        arrangement: {
          id: 'a1',
          libraryId: 'lib1',
          songId: 'song1',
          name: 'Original',
          source: '{key: G}\n[G]Hello',
          deletedAt: null,
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
        },
        siblings: [],
        status: 'ok',
      },
      { capoApplicable: true, fallbackArrangementName: 'Original', notation: 'solfege' },
    )
    expect(nextUp?.effectiveKey).toBe('Sib')

    // Print 2-column height estimator budgets setup banners as cards and sums nested vocalCue lines
    const cueLayout = layoutChart(
      parseChart(
        '{c: Setup}\n\n{start_of_verse}\n{soh: Cue}\n[G]Line 1\n[C]Line 2\n{eoh}\n{end_of_verse}',
      ),
      {},
    )
    const setupBlock = cueLayout.blocks[0]
    const verseBlock = cueLayout.blocks[1]
    if (setupBlock === undefined || verseBlock === undefined) {
      throw new Error('Expected setup and verse blocks')
    }
    const setupHeight = estimatePrintBlockHeightPt(setupBlock, 'standard')
    const verseHeight = estimatePrintBlockHeightPt(verseBlock, 'standard')
    expect(setupHeight).toBeGreaterThan(40)
    expect(verseHeight).toBeGreaterThan(100)
    expect(
      buildTwoColumnSpreads(cueLayout.blocks, { textSize: 'standard' }).length,
    ).toBeGreaterThan(0)
  })
})
