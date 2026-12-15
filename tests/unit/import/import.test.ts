import JSZip from 'jszip'
import { describe, expect, it, vi } from 'vitest'

import {
  buildHardenedZipBlob,
  crc32Of,
  openHardenedZip,
  readHardenedZip,
  ZipChunkLoadError,
  ZipError,
} from '@/archive/zip'
import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import { batchFiles, batchZipFiles } from '@/export/batch'
import { zipFile } from '@/export/download'
import { parseChart } from '@/music'
import { convert } from '@/import/convert'
import { classifyLine, detectFormat, normalizeOnSongKeyValue } from '@/import/detect'
import {
  decodeText,
  MAX_FILE_BYTES,
  MAX_IMPORT_ZIPS,
  MAX_REJECTION_ITEMS,
  MAX_SOURCE_BYTES,
  readFiles,
  stemOf,
} from '@/import/read-files'
import { exportSetlistBundle } from '@/setlists/bundle'
import { parseChartsManifest } from '../../../src/shared/charts-manifest'
import {
  arrangementBodyFits,
  candidateFrom,
  defaultArrangementNameOf,
  defaultChoice,
  describe as describeCandidate,
  duplicateIndex,
  findDuplicates,
  importItem,
  resolveGroupDefaults,
} from '@/import/review'

/** Import (B2 PLAN.md §7, §17 AM1, AM2, AM13, AM14). Expected outputs are written by hand. */
function file(
  name: string,
  content: string | Uint8Array,
): { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> } {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  return {
    name,
    size: bytes.length,
    arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
  }
}

describe('reading files', () => {
  it('keeps a UTF-8 BOM and CRLF, so an untouched chart re-encodes to the same bytes', async () => {
    const bytes = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode('{title: Ñ}\r\n[G]x'),
    ])
    const [result] = await readFiles([file('a.chordpro', bytes)])
    expect(result?.kind).toBe('text')
    const text = result?.kind === 'text' ? result.text : ''
    expect(text.startsWith('\uFEFF')).toBe(true)
    expect([...new TextEncoder().encode(text)]).toEqual([...bytes])
  })

  it('rejects what it can’t import, by name, with one reason each', async () => {
    const results = await readFiles([
      file('scan.pdf', '%PDF'),
      file('utf16-odd.txt', new Uint8Array([0xff, 0xfe, 0x41])),
      file('nul.txt', new Uint8Array([0x41, 0x00, 0x42])),
      file('bad.txt', new Uint8Array([0xc3, 0x28])),
      file('blank.cho', '\uFEFF  \n'),
      file('big.txt', 'x'.repeat(70_000)),
    ])
    expect(results.map((result) => (result.kind === 'rejected' ? result.reason : 'ok'))).toEqual([
      'type',
      'unreadable',
      'unreadable',
      'unreadable',
      'empty',
      'tooLarge',
    ])
  })

  it('stops at 100 files and never reads a file over the size limit', async () => {
    let reads = 0
    const huge = {
      name: 'huge.txt',
      size: 10_000_000,
      arrayBuffer: () => {
        reads += 1
        return Promise.resolve(new ArrayBuffer(0))
      },
    }
    const many = Array.from({ length: 101 }, (_, i) => file(`s${i}.txt`, 'la'))
    const results = await readFiles([huge, ...many])
    expect(reads).toBe(0)
    expect(results[0]).toEqual({ kind: 'rejected', name: 'huge.txt', reason: 'tooLarge' })
    // 102 files: the 101st and 102nd are over the limit.
    expect(results.at(-1)).toEqual({ kind: 'rejected', name: 's100.txt', reason: 'tooMany' })
    expect(
      results.filter((result) => result.kind === 'rejected' && result.reason === 'tooMany'),
    ).toHaveLength(2)
  })

  it('decodes strictly and names files by their stem', () => {
    expect(decodeText(new Uint8Array([0xe2, 0x82]))).toBeNull()
    expect(stemOf('Luz del Alba.chopro')).toBe('Luz del Alba')
    expect(stemOf('notes.md')).toBe('notes.md')
  })
})

describe('detecting the format', () => {
  it.each([
    ['ChordPro by extension', 'Title: X\n[G]Luz', '.cho', 'chordpro'],
    [
      'OnSong by extension even with inline chords',
      'Title: Luz\nKey: G\n\n[G]Luz',
      '.onsong',
      'onsong',
    ],
    ['.onsong that is really ChordPro', '{title: Luz}\n[G]x', '.onsong', 'chordpro'],
    [
      'OnSong headers before inline chords in a .txt',
      'Title: Luz\nKey: G\n[G]Luz',
      '.txt',
      'onsong',
    ],
    ['ChordPro directives in a .txt', '{title: Luz}\nx', '.txt', 'chordpro'],
    ['inline chords in pasted text', '[G]Amazing [C]grace', null, 'chordpro'],
    ['chords over lyrics', 'G     C\nAmazing grace', '.txt', 'chordsOverLyrics'],
    ['a .crd with no brackets', 'D  A\nLuz', '.crd', 'chordsOverLyrics'],
    ['lyrics only', 'Amazing grace\nhow sweet', '.txt', 'lyricsOnly'],
    ['markers alone are not a chord line', '| x2 |\nwords', '.txt', 'lyricsOnly'],
  ] as const)('%s', (_label, text, extension, expected) => {
    expect(detectFormat(text, extension)).toBe(expected)
  })

  it('needs a real chord on a chord line, and keeps mostly-chord lines as written', () => {
    expect(classifyLine('G  C  | x2')).toBe('chords')
    expect(classifyLine('| x2 |')).toBe('other')
    expect(classifyLine('G C and more')).toBe('mixed')
    expect(classifyLine('A new day')).toBe('other')
  })
})

/** Chords-over-lyrics conversion of one chord line and its lyric, through `convert`. */
function merged(chords: string, lyric: string): { source: string; padded: boolean } {
  const result = convert(`${chords}\n${lyric}\n`, 'chordsOverLyrics')
  return { source: result.source, padded: result.flags.some((flag) => flag.code === 'padded') }
}

describe('converting', () => {
  it('merges chords into the lyric at their columns, accents counted once', () => {
    expect(merged('G       C', 'Amazing grace')).toEqual({
      source: '[G]Amazing [C]grace\n',
      padded: false,
    })
    // NFD "Corazón": the combining accent takes no column.
    expect(merged('     D', 'Corazo\u0301n abierto').source).toBe('Coraz[D]o\u0301n abierto\n')
    expect(merged('G          D', 'Luz')).toEqual({ source: '[G]Luz        [D]\n', padded: true })
  })

  it('keeps repeat markers as annotations and chord-only lines with their gaps', () => {
    expect(convert('G   C   x2\n', 'chordsOverLyrics').source).toBe('[G]   [C]   [*x2]\n')
    // The bar sits at column 5: the `e` of "de".
    expect(merged('G    |', 'Luz de mi')).toEqual({ source: '[G]Luz d[*|]e mi\n', padded: false })
  })

  it('reads English and Spanish section labels, never with a hyphenated kind', () => {
    const section = (label: string) => convert(`${label}\nG\nLuz\n`, 'chordsOverLyrics').source
    expect(section('Verse 2:')).toContain('{start_of_verse: Verse 2}')
    expect(section('[Coro]')).toContain('{start_of_chorus: Coro}')
    expect(section('Pre-Chorus')).toMatch(/\{start_of_\w+: Pre-Chorus\}/)
    expect(section('Pre-Chorus')).not.toContain('start_of_pre-')
    expect(section('Puente:')).toContain('{start_of_bridge: Puente}')
    expect(section('Verse of the day')).not.toContain('{start_of_')
  })

  it('converts chords over lyrics with sections, and suggests a title without taking it', () => {
    const text = 'Luz del Alba\n\nVerse 1:\nG       C\nAmazing grace\n\nCoro\nD\nLuz\n'
    const result = convert(text, 'chordsOverLyrics')
    expect(result.source).toBe(
      'Luz del Alba\n\n{start_of_verse: Verse 1}\n[G]Amazing [C]grace\n{end_of_verse}\n\n{start_of_chorus: Coro}\n[D]Luz\n{end_of_chorus}\n',
    )
    expect(result.suggestions).toEqual([{ field: 'title', value: 'Luz del Alba', line: 0 }])
    expect(result.title).toBeNull()
    expect(result.flags).toContainEqual({ line: 1, code: 'checkTitle' })
  })

  it('takes a suggested title only when accepted (AM1)', () => {
    const text = 'Luz del Alba\n\nG\nLuz\n'
    const result = convert(text, 'chordsOverLyrics', { accepted: new Set(['title']) })
    expect(result.source).toBe('{title: Luz del Alba}\n\n[G]Luz\n')
    expect(result.title).toBe('Luz del Alba')
  })

  it('converts OnSong headers and runs the body through the chords-over-lyrics converter (AM14)', () => {
    const text =
      'Title: Luz\nArtist: Ana\nKey: G\nCCLI: 123\nFlow: V1 C\n\nVerse 1:\nG     C\nLuz del alba\n[D]Inline'
    expect(convert(text, 'onsong').source).toBe(
      '{title: Luz}\n{artist: Ana}\n{key: G}\n{meta: ccli 123}\n{c: Flow: V1 C}\n\n{start_of_verse: Verse 1}\n[G]Luz de[C]l alba\n[D]Inline\n{end_of_verse}',
    )
    expect(convert(text, 'onsong').flags).toContainEqual({ line: 5, code: 'unknownHeader' })
  })

  it('suggests an OnSong title and artist, keeping them as lyrics until accepted (AM1)', () => {
    const text = 'Luz del Alba\nAna Ruiz\nKey: G\n\nLuz'
    const plain = convert(text, 'onsong')
    expect(plain.source).toBe('{key: G}\nLuz del Alba\nAna Ruiz\n\nLuz')
    expect(plain.suggestions.map((s) => s.field)).toEqual(['title', 'artist'])
    const accepted = convert(text, 'onsong', { accepted: new Set(['title', 'artist']) })
    expect(accepted.source).toBe('{title: Luz del Alba}\n{key: G}\n{artist: Ana Ruiz}\n\nLuz')
  })

  it('keeps header values with braces as written lines', () => {
    const result = convert('Title: A {b}\n\nLuz', 'onsong')
    expect(result.source).toBe('Title: A {b}\n\nLuz')
    expect(result.flags).toContainEqual({ line: 1, code: 'headerBraces' })
  })

  it('never drops a character: every input word is still in the output', () => {
    const text =
      'Gracia\n\nIntro\nG  C  | x2\nVerse\nD        A\nTe doy mi corazón\nG C and more\n# not a comment\n[odd] text {brace}'
    const output = convert(text, 'chordsOverLyrics').source
    for (const word of text.split(/\s+/).filter((w) => w !== '')) {
      expect(output.replace(/\[\*?|\]/g, ' ')).toContain(word.replace(/[[\]]/g, ''))
    }
  })

  it('returns ChordPro exactly as read', () => {
    const text = '\uFEFF{title: Luz}\r\n[G]x\r\n'
    expect(convert(text, 'chordpro')).toEqual({
      source: text,
      title: 'Luz',
      suggestions: [],
      flags: [],
    })
  })

  it('produces charts B1 reads as structured', () => {
    const output = convert('Verse 1:\nG     C\nLuz del alba', 'chordsOverLyrics').source
    const parsed = parseChart(output)
    expect(parsed.mode).toBe('structured')
    expect(parsed.sections.map((section) => section.kind)).toEqual(['verse'])
  })
})

describe('review', () => {
  it('reads title, key and language from the chart that would be saved (AM2)', () => {
    const candidate = candidateFrom(
      'a',
      'luz.chordpro',
      '.chordpro',
      '{title: Luz}\n{key: G}\n{meta: language es}\n[G]x',
    )
    expect(describeCandidate(candidate, 'Untitled song')).toMatchObject({
      title: 'Luz',
      key: 'G',
      language: 'es',
    })
    candidate.edited = '{title: Sol}\n{key: A}\n[A]x'
    expect(describeCandidate(candidate, 'Untitled song')).toMatchObject({
      title: 'Sol',
      key: 'A',
      language: null,
    })
  })

  it('changes only the {title} and {key} lines when those fields are edited', () => {
    const candidate = candidateFrom(
      'a',
      'luz.chordpro',
      '.chordpro',
      '\uFEFF{title: Luz}\r\n{key: G}\r\n[G]x',
    )
    candidate.title = 'Luz Nueva'
    candidate.chartKey = 'A'
    expect(describeCandidate(candidate, 'Untitled song').source).toBe(
      '\uFEFF{title: Luz Nueva}\r\n{key: A}\r\n[G]x',
    )
  })

  it('names the song from the title field when the chart has no {title}', () => {
    const candidate = candidateFrom('a', 'luz.chordpro', '.chordpro', '[G]x')
    expect(describeCandidate(candidate, 'Untitled song').title).toBe('luz')
    candidate.title = 'Luz'
    const described = describeCandidate(candidate, 'Untitled song')
    expect(described.title).toBe('Luz')
    expect(described.source).toBe('[G]x')
    expect(describeCandidate(candidateFrom('p', null, null, 'la la'), 'Untitled song').title).toBe(
      'Untitled song',
    )
  })

  it('finds the same chart and the same title, and picks the default choice (D2)', () => {
    const index = duplicateIndex(
      [{ id: 's1', title: 'Corazón, Abierto', alternateTitle: null }],
      [{ songId: 's1', source: '{title: X}\n[G]x' }],
    )
    const same = describeCandidate(candidateFrom('a', 'x.cho', '.cho', '{title: X}\n[G]x'), 'U')
    const dup = findDuplicates(same, index, [], 'a')
    expect(dup.sameChart).toEqual(['s1'])
    expect(defaultChoice(dup)).toBe('skip')
    const titled = describeCandidate(
      candidateFrom('b', 'y.cho', '.cho', '{title: corazon abierto}\n[D]y'),
      'U',
    )
    const byTitle = findDuplicates(titled, index, [{ key: 'c', title: 'Corazón abierto!' }], 'b')
    expect(byTitle).toEqual({ sameChart: [], sameTitle: ['s1'], sameTitleInImport: ['c'] })
    expect(defaultChoice(byTitle)).toBe('new')
  })

  it('turns choices into the import plan', () => {
    const candidate = candidateFrom('a', 'Gracia.txt', '.txt', 'G\nGracia')
    const described = describeCandidate(candidate, 'U')
    const names = { original: 'Original', imported: 'Imported' }
    expect(importItem(candidate, described, names)).toMatchObject({
      kind: 'song',
      arrangementName: 'Original',
      fields: { title: 'Gracia' },
    })
    candidate.choice = 'arrangement'
    candidate.target = { kind: 'song', songId: 's1' }
    expect(importItem(candidate, described, names)).toEqual({
      kind: 'arrangement',
      songId: 's1',
      name: 'Gracia',
      source: '[G]Gracia',
    })
    candidate.choice = 'skip'
    expect(importItem(candidate, described, names)).toBeNull()
  })
})

describe('import flags, trailing chords and look-alike headers', () => {
  it('keeps trailing chords in order past the end of the lyric', () => {
    // Chords at columns 5, 10 and 14 keep those columns in the padded lyric.
    expect(merged('     G    C   D', 'Hi')).toEqual({
      source: 'Hi   [G]     [C]    [D]\n',
      padded: true,
    })
  })

  it('flags only brackets that hold text other than a chord', () => {
    const plain = convert('Title: Luz\n\n[G]Luz del [C]alba', 'onsong')
    expect(plain.flags.filter((flag) => flag.code === 'bracketText')).toEqual([])
    const odd = convert('Title: Luz\n\n[G]Luz [softly] del alba', 'onsong')
    expect(odd.flags.filter((flag) => flag.code === 'bracketText')).toEqual([
      { line: 3, code: 'bracketText' },
    ])
  })

  it('asks to check the title of a ChordPro chart that has no {title}', () => {
    expect(convert('[G]Luz', 'chordpro').flags).toEqual([{ line: 1, code: 'checkTitle' }])
    expect(convert('{title: Luz}\n[G]Luz', 'chordpro').flags).toEqual([])
  })

  it('keeps a lyric that only looks like a header as a lyric (AM1)', () => {
    const text = 'Title: Love Song\n\nKey: of my heart\nTime: is passing by'
    const result = convert(text, detectFormat(text, '.txt'))
    expect(result.source).toContain('Key: of my heart')
    expect(result.source).toContain('Time: is passing by')
    expect(result.source).not.toMatch(/\{key:|\{time:/)
    expect(convert('Title: Luz\nKey: G\nTime: 6/8\n\n[G]Luz', 'onsong').source).toBe(
      '{title: Luz}\n{key: G}\n{time: 6/8}\n\n[G]Luz',
    )
  })

  it('stops showing flags and suggestions once the chart text is edited', () => {
    const candidate = candidateFrom('c1', 'luz.txt', '.txt', 'Luz\n\n[x]Hola')
    expect(describeCandidate(candidate, 'Untitled').flags.length).toBeGreaterThan(0)
    candidate.edited = '{title: Luz}\nHola'
    const edited = describeCandidate(candidate, 'Untitled')
    expect(edited.flags).toEqual([])
    expect(edited.suggestions).toEqual([])
    expect(edited.title).toBe('Luz')
    // Edited text with no title, and no title typed, still asks for one.
    candidate.edited = 'Hola'
    expect(describeCandidate(candidate, 'Untitled').flags).toEqual([
      { line: 1, code: 'checkTitle' },
    ])
    candidate.title = 'Luz'
    expect(describeCandidate(candidate, 'Untitled').flags).toEqual([])
  })
})

describe('import keys and free-text details', () => {
  it('reads every B1 key spelling, and keeps reading headers after an odd one', () => {
    expect(convert('Title: Song\nKey: A minor\nTempo: 120\n\n[Am]Hi', 'onsong').source).toBe(
      '{title: Song}\n{key: A minor}\n{tempo: 120}\n\n[Am]Hi',
    )
    expect(detectFormat('Title: Song\nKey: A minor\nTempo: 120', '.txt')).toBe('onsong')
    const odd = convert('Title: Song\nKey: H#\nTempo: 120\n\n[G]Hi', 'onsong', {
      extension: '.onsong',
    })
    expect(odd.source).toBe('{title: Song}\nKey: H#\n{tempo: 120}\n\n[G]Hi')
    expect(odd.flags).toEqual([{ line: 2, code: 'headerValue' }])
  })

  it('flags free-text details read from a file that isn’t .onsong (AM1)', () => {
    const text = 'Title: Psalm\nArtist: You made the heavens\n\n[G]Sing'
    const txt = convert(text, 'onsong', { extension: '.txt' })
    expect(txt.source).toContain('{artist: You made the heavens}')
    expect(txt.flags).toEqual([{ line: 2, code: 'readAsDetails' }])
    expect(convert(text, 'onsong', { extension: '.onsong' }).flags).toEqual([])
  })

  it('never writes a key the engine can’t read, and holds the card', () => {
    const candidate = candidateFrom('c1', 'luz.chordpro', '.chordpro', '{title: Luz}\n[G]Luz')
    candidate.chartKey = 'H#'
    const described = describeCandidate(candidate, 'Untitled')
    expect(described.invalidEdit).toBe(true)
    expect(described.source).toBe('{title: Luz}\n[G]Luz')
    candidate.chartKey = 'Ebmin'
    expect(describeCandidate(candidate, 'Untitled')).toMatchObject({
      invalidEdit: false,
      key: 'Ebmin',
    })
  })
})

describe('OnSong headers and edited chart text', () => {
  it('ends the OnSong headers at the first blank line (Sol and Opus probes, AM1)', () => {
    expect(
      convert('Title: The Key\nArtist: Ana\n\nKey: of my heart\nOpen the door', 'onsong', {
        extension: '.onsong',
      }).source,
    ).toBe('{title: The Key}\n{artist: Ana}\n\nKey: of my heart\nOpen the door')
    const lyric = convert(
      'Title: The Key\n\nKey: of my heart\nArtist: You made the heavens\nOpen the door',
      'onsong',
      { extension: '.onsong' },
    )
    expect(lyric.source).toBe(
      '{title: The Key}\n\nKey: of my heart\nArtist: You made the heavens\nOpen the door',
    )
    expect(lyric.flags).not.toContainEqual({ line: 4, code: 'readAsDetails' })
    expect(
      convert('Title: Song\nKey: G\n\nTime: is passing by\n[G]Hello there\n', 'onsong').source,
    ).toBe('{title: Song}\n{key: G}\n\nTime: is passing by\n[G]Hello there\n')
  })

  it('flags a header as song details only when it became song details', () => {
    const flow = convert('Title: Psalm\nFlow: V1 C1\n\n[G]Sing', 'onsong', { extension: '.txt' })
    expect(flow.flags).toEqual([{ line: 2, code: 'unknownHeader' }])
    const braces = convert('Title: Psalm\nArtist: Ana {live}\n\n[G]Sing', 'onsong', {
      extension: '.txt',
    })
    expect(braces.flags).toEqual([{ line: 2, code: 'headerBraces' }])
  })

  it('checks edited chart text for odd brackets, numbered as the text box shows them', () => {
    const candidate = candidateFrom(
      'c1',
      'luz.chordpro',
      '.chordpro',
      '{title: Luz}\n[G]Luz del [softly] alba\n[G]Otra lina',
    )
    expect(describeCandidate(candidate, 'Untitled').flags).toEqual([])
    // A typo fixed on another line: the bracket still needs a look.
    candidate.edited = '{title: Luz}\n[G]Luz del [softly] alba\n[G]Otra linea [N.C.] [*rit.]'
    expect(describeCandidate(candidate, 'Untitled').flags).toEqual([
      { line: 2, code: 'bracketText' },
    ])
  })
})

interface RawZipSpec {
  readonly name: string
  readonly data: Uint8Array
  readonly method?: number
  readonly cdBitFlag?: number
  readonly lhBitFlag?: number
  readonly lhCrc32?: number
  readonly lhCompressedSize?: number
  readonly lhUncompressedSize?: number
  readonly cdCrc32?: number
  readonly cdCompressedSize?: number
  readonly cdUncompressedSize?: number
  readonly descriptor?: 'sig16' | 'raw12' | 'bad' | 'none'
  readonly extraLocalOffsetShift?: number
}

function buildCustomZip(specs: readonly RawZipSpec[]): Uint8Array {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const cdParts: Uint8Array[] = []
  let offset = 0

  for (const spec of specs) {
    const nameBytes = enc.encode(spec.name)
    const method = spec.method ?? 0
    const crc = crc32Of(spec.data)
    const cdCrc = spec.cdCrc32 ?? crc
    const cdComp = spec.cdCompressedSize ?? spec.data.length
    const cdUncomp = spec.cdUncompressedSize ?? spec.data.length
    const cdFlag = spec.cdBitFlag ?? 0
    const lhFlag = spec.lhBitFlag ?? cdFlag
    const isBit3 = (lhFlag & 0x0008) !== 0
    const lhCrc = spec.lhCrc32 ?? (isBit3 ? 0 : cdCrc)
    const lhComp = spec.lhCompressedSize ?? (isBit3 ? 0 : cdComp)
    const lhUncomp = spec.lhUncompressedSize ?? (isBit3 ? 0 : cdUncomp)

    const descriptorKind = spec.descriptor ?? (isBit3 ? 'sig16' : 'none')
    let dd = new Uint8Array(0)
    if (descriptorKind === 'sig16') {
      dd = new Uint8Array(16)
      const dv = new DataView(dd.buffer)
      dv.setUint32(0, 0x08074b50, true)
      dv.setUint32(4, cdCrc, true)
      dv.setUint32(8, cdComp, true)
      dv.setUint32(12, cdUncomp, true)
    } else if (descriptorKind === 'raw12') {
      dd = new Uint8Array(12)
      const dv = new DataView(dd.buffer)
      dv.setUint32(0, cdCrc, true)
      dv.setUint32(4, cdComp, true)
      dv.setUint32(8, cdUncomp, true)
    } else if (descriptorKind === 'bad') {
      dd = new Uint8Array(16)
      const dv = new DataView(dd.buffer)
      dv.setUint32(0, 0x08074b50, true)
      dv.setUint32(4, (cdCrc ^ 0xff) >>> 0, true)
      dv.setUint32(8, cdComp, true)
      dv.setUint32(12, cdUncomp, true)
    }

    const lh = new Uint8Array(30 + nameBytes.length)
    const lhv = new DataView(lh.buffer)
    lhv.setUint32(0, 0x04034b50, true)
    lhv.setUint16(4, 20, true)
    lhv.setUint16(6, lhFlag, true)
    lhv.setUint16(8, method, true)
    lhv.setUint32(14, lhCrc, true)
    lhv.setUint32(18, lhComp, true)
    lhv.setUint32(22, lhUncomp, true)
    lhv.setUint16(26, nameBytes.length, true)
    lh.set(nameBytes, 30)

    const cd = new Uint8Array(46 + nameBytes.length)
    const cdv = new DataView(cd.buffer)
    cdv.setUint32(0, 0x02014b50, true)
    cdv.setUint16(4, 20, true)
    cdv.setUint16(6, 20, true)
    cdv.setUint16(8, cdFlag, true)
    cdv.setUint16(10, method, true)
    cdv.setUint32(16, cdCrc, true)
    cdv.setUint32(20, cdComp, true)
    cdv.setUint32(24, cdUncomp, true)
    cdv.setUint16(28, nameBytes.length, true)
    cdv.setUint32(42, Math.max(0, offset + (spec.extraLocalOffsetShift ?? 0)), true)
    cd.set(nameBytes, 46)

    localParts.push(lh, spec.data, dd)
    cdParts.push(cd)
    offset += lh.length + spec.data.length + dd.length
  }

  const cdOffset = offset
  const cdSize = cdParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, specs.length, true)
  ev.setUint16(10, specs.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdOffset, true)

  const total = cdOffset + cdSize + eocd.length
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

describe('multi-file ZIP chart import and hardened two-phase preflight', () => {
  it('round-trips subset song exports (batchFiles + zipFile), setlist bundles, and full backups (ignoring drafts/*)', async () => {
    // 1. Subset song export round-trip with UTF-8 BOM + CRLF preserved byte for byte.
    const bomSource = '\uFEFF{title: Gracia Sublime}\r\n[G]Gracia'
    const batch = await batchFiles(
      [
        { id: '1', title: 'Gracia Sublime' },
        { id: '2', title: 'Roca Eterna' },
      ],
      [
        { songId: '1', name: 'Original', source: bomSource },
        { songId: '2', name: 'Original', source: '{title: Roca Eterna}\n[C]Roca' },
      ],
      'chordpro',
      'Untitled',
    )
    const subsetZip = await zipFile('subset.zip', batch.files)
    const subsetBytes = new Uint8Array(await subsetZip.blob.arrayBuffer())
    const subsetResults = await readFiles([file('subset.zip', subsetBytes)])
    expect(subsetResults).toHaveLength(2)
    expect(subsetResults.every((r) => r.kind === 'text')).toBe(true)
    const gracia = subsetResults.find(
      (r) => r.kind === 'text' && r.sourceName === 'Gracia Sublime.chordpro',
    )
    expect(gracia?.kind === 'text' ? gracia.text : '').toBe(bomSource)

    // 2. Setlist bundle ZIP -> extracts charts/* + emits truthful setlistManifest hint.
    const songUuid = '10000000-0000-4000-8000-000000000001'
    const arrUuid = '10000000-0000-4000-8000-000000000002'
    const setlistUuid = '10000000-0000-4000-8000-000000000003'
    const entryUuid = '10000000-0000-4000-8000-000000000004'
    const libUuid = '10000000-0000-4000-8000-000000000005'
    const bundle = await exportSetlistBundle(
      {
        setlist: {
          id: setlistUuid,
          libraryId: libUuid,
          name: 'Sunday',
          date: '2026-12-08',
          notes: null,
          isArchived: false,
          revision: 1,
          updatedAt: 1000,
          deletedAt: null,
        },
        entries: [
          {
            entry: {
              id: entryUuid,
              libraryId: libUuid,
              setlistId: setlistUuid,
              arrangementId: arrUuid,
              position: 0,
              keyOverride: null,
              capoOverride: null,
              revision: 1,
              updatedAt: 1000,
              deletedAt: null,
            },
            song: {
              id: songUuid,
              libraryId: libUuid,
              title: 'Holy Forever',
              titleSort: 'holy forever',
              language: 'en',
              isFavorite: 0,
              isDraft: 0,
              isArchived: 0,
              revision: 1,
              updatedAt: 1000,
              deletedAt: null,
            },
            arrangement: {
              id: arrUuid,
              libraryId: libUuid,
              songId: songUuid,
              name: 'Original',
              source: '{title: Holy Forever}\n[G]A thousand generations',
              revision: 1,
              updatedAt: 1000,
              deletedAt: null,
            },
            siblings: [],
            status: 'ok',
          },
        ],
      },
      'Untitled',
      new Date('2026-12-08T12:00:00Z'),
    )
    const bundleBytes = new Uint8Array(await bundle.file.blob.arrayBuffer())
    const bundleResults = await readFiles([file(bundle.file.name, bundleBytes)])
    expect(bundleResults).toContainEqual({
      kind: 'rejected',
      name: `${bundle.file.name} / setlist.json`,
      reason: 'setlistManifest',
    })
    expect(bundleResults.some((r) => r.kind === 'text' && r.text.includes('Holy Forever'))).toBe(
      true,
    )

    // 3. Full backup ZIP -> ignores drafts/* recovery edits, extracts charts/*, hints backupManifest.
    const backup = await exportFullBackup(
      {
        songs: new Map([
          [
            songUuid,
            {
              id: songUuid,
              libraryId: libUuid,
              title: 'Backup Song',
              titleSort: 'backup song',
              language: 'en',
              isFavorite: 0,
              isDraft: 0,
              isArchived: 0,
              revision: 1,
              updatedAt: 1000,
              deletedAt: null,
            },
          ],
        ]),
        arrangements: new Map([
          [
            arrUuid,
            {
              id: arrUuid,
              libraryId: libUuid,
              songId: songUuid,
              name: 'Original',
              source: '{title: Backup Song}\n[C]Saved chart',
              revision: 1,
              updatedAt: 1000,
              deletedAt: null,
            },
          ],
        ]),
        setlists: new Map(),
        setlistEntries: new Map(),
        tags: new Map(),
        songTags: new Map(),
        preferences: [],
        partial: false,
        openConflicts: [],
      },
      {
        fallbackName: 'Untitled',
        appVersion: '0.3.0',
        unresolvedDrafts: [
          {
            kind: 'unsaved',
            songId: songUuid,
            songTitle: 'Backup Song',
            arrangementId: arrUuid,
            text: '{title: Unsaved Recovery Draft}\n[D]Do not import as ordinary chart',
          },
        ],
        now: new Date('2026-12-08T12:00:00Z'),
      },
    )
    const backupBytes = new Uint8Array(await backup.file.blob.arrayBuffer())
    const backupResults = await readFiles([file(backup.file.name, backupBytes)])
    expect(backupResults).toContainEqual({
      kind: 'rejected',
      name: `${backup.file.name} / backup.json`,
      reason: 'backupManifest',
    })
    const backupTexts = backupResults.filter((r) => r.kind === 'text')
    expect(backupTexts).toHaveLength(1)
    expect(backupTexts[0]?.text).toContain('Saved chart')
  })

  it('filters Finder metadata, normalizes NFD names to NFC, skips non-chart/oversized/over-cap entries BEFORE decompression, and enforces caps', async () => {
    const nfdName = 'Sunday/Cancio\u0301n.chordpro'
    const mixedBlob = await buildHardenedZipBlob([
      { name: '__MACOSX/Sunday/._Song.chordpro', text: 'junk' },
      { name: 'Sunday/.DS_Store', text: 'junk' },
      { name: 'Sunday/Thumbs.db', text: 'junk' },
      { name: nfdName, text: '[G]Sin titulo en header' },
      { name: 'Sunday/scan.pdf', text: '%PDF-1.7' },
      { name: 'Sunday/nested.zip', text: 'PK\x03\x04' },
      { name: 'Sunday/huge.txt', text: 'a'.repeat(MAX_FILE_BYTES + 100) },
      { name: 'Sunday/z-over-cap.cho', text: '[C]Over the limit' },
    ])
    const mixedBytes = new Uint8Array(await mixedBlob.arrayBuffer())

    // Spy on JSZip.loadAsync to confirm skipped / oversized / over-cap entries NEVER call internalStream!
    const streamedNames: string[] = []
    const origLoad = JSZip.loadAsync.bind(JSZip)
    const loadSpy = vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (...args) => {
      const zip = await origLoad(...args)
      for (const entry of Object.values(zip.files)) {
        const streamable = entry as unknown as {
          internalStream(type: 'uint8array'): unknown
        }
        const origStream = streamable.internalStream.bind(streamable)
        vi.spyOn(streamable, 'internalStream').mockImplementation((type) => {
          streamedNames.push(entry.name)
          return origStream(type)
        })
      }
      return zip
    })

    try {
      // maxItems = 3: loose1 (slot 1) -> Canción (slot 2) -> huge.txt (slot 3, tooLarge without decompressing) ->
      // z-over-cap.cho (tooMany without decompressing) -> loose2 (tooMany)!
      const results = await readFiles(
        [file('loose1.txt', '[G]Loose 1'), file('mixed.zip', mixedBytes), file('loose2.txt', 'x')],
        { maxItems: 3 },
      )
      expect(streamedNames).toEqual([nfdName])
      expect(results).toContainEqual({
        kind: 'rejected',
        name: 'mixed.zip / Sunday/scan.pdf',
        reason: 'type',
      })
      expect(results).toContainEqual({
        kind: 'rejected',
        name: 'mixed.zip / Sunday/nested.zip',
        reason: 'nestedZip',
      })
      expect(results).toContainEqual({
        kind: 'rejected',
        name: 'mixed.zip / Sunday/huge.txt',
        reason: 'tooLarge',
      })
      expect(results).toContainEqual({
        kind: 'rejected',
        name: 'mixed.zip / Sunday/z-over-cap.cho',
        reason: 'tooMany',
      })
      expect(results).toContainEqual({
        kind: 'rejected',
        name: 'loose2.txt',
        reason: 'tooMany',
      })
      const nfcChart = results.find((r) => r.kind === 'text' && r.sourceName === 'Canción.chordpro')
      expect(nfcChart?.kind).toBe('text')
      if (nfcChart?.kind === 'text') {
        const cand = candidateFrom(
          'c1',
          nfcChart.name,
          nfcChart.extension,
          nfcChart.text,
          nfcChart.sourceName,
        )
        expect(describeCandidate(cand, 'Untitled').title).toBe('Canción')
      }
    } finally {
      loadSpy.mockRestore()
    }

    // Empty ZIP -> zipEmpty, MAX_IMPORT_ZIPS cap (21st ZIP rejected as tooManyZips), and chunk-load failure -> zipLoadFailed.
    const emptyBlob = await buildHardenedZipBlob([{ name: '__MACOSX/._ghost.cho', text: 'x' }])
    const emptyBytes = new Uint8Array(await emptyBlob.arrayBuffer())
    const emptyMany = Array.from({ length: MAX_IMPORT_ZIPS + 1 }, (_, i) =>
      file(`e${i}.zip`, emptyBytes),
    )
    const emptyRes = await readFiles(emptyMany)
    expect(emptyRes.filter((r) => r.kind === 'rejected' && r.reason === 'zipEmpty')).toHaveLength(
      MAX_IMPORT_ZIPS,
    )
    expect(emptyRes.at(-1)).toEqual({
      kind: 'rejected',
      name: `e${MAX_IMPORT_ZIPS}.zip`,
      reason: 'tooManyZips',
    })

    const chunkFail = await readFiles([file('a.zip', emptyBytes)], {
      loadArchive: () => Promise.reject(new ZipChunkLoadError()),
    })
    expect(chunkFail).toEqual([{ kind: 'rejected', name: 'a.zip', reason: 'zipLoadFailed' }])

    // Bounded rejections: 40 unsupported files inside one ZIP produce MAX_REJECTION_ITEMS individual rows + 1 summary row.
    const manyPdfsBlob = await buildHardenedZipBlob(
      Array.from({ length: MAX_REJECTION_ITEMS + 15 }, (_, i) => ({
        name: `doc-${String(i).padStart(2, '0')}.pdf`,
        text: '%PDF',
      })),
    )
    const manyPdfsBytes = new Uint8Array(await manyPdfsBlob.arrayBuffer())
    const manyPdfRes = await readFiles([file('pdfs.zip', manyPdfsBytes)])
    expect(manyPdfRes).toHaveLength(MAX_REJECTION_ITEMS + 1)
    expect(manyPdfRes.at(-1)).toEqual({
      kind: 'rejected',
      name: 'pdfs.zip',
      reason: 'type',
      count: 15,
    })

    // Phase 2 failure (forged ZIP bomb or chunk load error) leaks zero partial results and refunds its claimed slot.
    const realZipMod = await import('@/archive/zip')
    for (const err of [
      new ZipError('tooLarge', 'Expanded beyond limit.'),
      new ZipChunkLoadError(),
    ]) {
      const expectedReason = err instanceof ZipChunkLoadError ? 'zipLoadFailed' : 'zipTooLarge'
      const refundRes = await readFiles(
        [file('bomb.zip', mixedBytes), file('after.chordpro', '{title: After}\n[G]Saved')],
        {
          maxItems: 1,
          loadArchive: () =>
            Promise.resolve({
              ...realZipMod,
              openHardenedZipFile: () =>
                Promise.resolve({
                  entries: [
                    { name: 'skip.pdf', isDir: false, uncompressedSize: 4 },
                    { name: 'claimed.chordpro', isDir: false, uncompressedSize: 20 },
                  ],
                  extractSelected: () => Promise.reject(err),
                }),
            }),
        },
      )
      expect(refundRes).toEqual([
        { kind: 'rejected', name: 'bomb.zip', reason: expectedReason },
        {
          kind: 'text',
          name: 'after.chordpro',
          extension: '.chordpro',
          text: '{title: After}\n[G]Saved',
        },
      ])
    }

    // ZipError code mapping through readFiles.
    const mappedCodes = [
      ['corrupted', 'zipCorrupted'],
      ['unsafePath', 'zipUnsafe'],
      ['symlink', 'zipUnsafe'],
      ['duplicatePath', 'zipUnsafe'],
      ['encrypted', 'zipEncrypted'],
      ['tooLarge', 'zipTooLarge'],
      ['tooManyEntries', 'zipTooManyEntries'],
    ] as const
    for (const [code, reason] of mappedCodes) {
      const mapped = await readFiles([file(`${code}.zip`, emptyBytes)], {
        loadArchive: () =>
          Promise.resolve({
            ...realZipMod,
            openHardenedZipFile: () => Promise.reject(new ZipError(code, 'injected')),
          }),
      })
      expect(mapped).toEqual([{ kind: 'rejected', name: `${code}.zip`, reason }])
    }
  })

  it('enforces bit-3 agreement, 12/16-byte data descriptors, non-overlapping records, and strict vs selective directory rules', async () => {
    const enc = new TextEncoder()
    const payload = enc.encode('{title: Bit3}\n[G]Hello')

    // 1. Valid 16-byte signatured & 12-byte signatureless bit-3 data descriptors pass both readers!
    const validSig16 = buildCustomZip([
      { name: 'a.chordpro', data: payload, cdBitFlag: 0x0008, descriptor: 'sig16' },
    ])
    const validRaw12 = buildCustomZip([
      { name: 'b.chordpro', data: payload, cdBitFlag: 0x0008, descriptor: 'raw12' },
    ])
    expect((await readHardenedZip(validSig16)).get('a.chordpro')).toEqual(payload)
    expect((await readHardenedZip(validRaw12)).get('b.chordpro')).toEqual(payload)

    // 2. Bit-3 mismatch between LH and CD -> corrupted.
    const bit3Mismatch = buildCustomZip([
      { name: 'a.chordpro', data: payload, cdBitFlag: 0x0008, lhBitFlag: 0, descriptor: 'sig16' },
    ])
    await expect(readHardenedZip(bit3Mismatch)).rejects.toMatchObject({ code: 'corrupted' })
    expect(() => openHardenedZip(bit3Mismatch)).toThrow(/flag mismatch/)

    // 3. Invalid / forged bit-3 data descriptor -> corrupted.
    const badDescriptor = buildCustomZip([
      { name: 'a.chordpro', data: payload, cdBitFlag: 0x0008, descriptor: 'bad' },
    ])
    await expect(readHardenedZip(badDescriptor)).rejects.toMatchObject({ code: 'corrupted' })

    // 4. Local vs Central CRC mismatch when bit 3 is clear -> corrupted.
    const lhCrcMismatch = buildCustomZip([
      { name: 'a.chordpro', data: payload, lhCrc32: (crc32Of(payload) ^ 1) >>> 0 },
    ])
    await expect(readHardenedZip(lhCrcMismatch)).rejects.toMatchObject({ code: 'corrupted' })

    // 5. Overlapping local member ranges: entry `a` claims a compressedSize extending into `b`'s valid LH.
    const overlapping = buildCustomZip([
      {
        name: 'a.chordpro',
        data: payload,
        cdCompressedSize: payload.length + 10,
        lhCompressedSize: payload.length + 10,
      },
      { name: 'b.chordpro', data: payload },
    ])
    await expect(readHardenedZip(overlapping)).rejects.toThrow(/Overlapping/)
    expect(() => openHardenedZip(overlapping)).toThrow(/Overlapping/)

    // 6. Canonical empty DEFLATE directory (Python zipfile): rejected by strict readHardenedZip,
    //    accepted by selective openHardenedZip!
    const deflateDirZip = buildCustomZip([
      {
        name: 'songs/',
        data: new Uint8Array([0x03, 0x00]),
        method: 8,
        cdCrc32: 0,
        cdCompressedSize: 2,
        cdUncompressedSize: 0,
      },
      { name: 'songs/a.chordpro', data: payload },
    ])
    await expect(readHardenedZip(deflateDirZip)).rejects.toMatchObject({ code: 'corrupted' })
    const handle = openHardenedZip(deflateDirZip)
    const extracted = await handle.extractSelected(new Set(['songs/a.chordpro']), {
      maxEntryBytes: MAX_SOURCE_BYTES,
      maxExpandedBytes: 1_000_000,
    })
    expect(extracted.get('songs/a.chordpro')).toEqual(payload)

    // 7. Strict readHardenedZip still throws tooLarge on an oversized entry while openHardenedZip opens cleanly.
    const oversizedBlob = await buildHardenedZipBlob([
      { name: 'big.txt', text: 'x'.repeat(2_000) },
      { name: 'ok.cho', text: '[G]Ok' },
    ])
    const oversizedBytes = new Uint8Array(await oversizedBlob.arrayBuffer())
    await expect(
      readHardenedZip(oversizedBytes, { maxEntryBytes: () => 500 }),
    ).rejects.toMatchObject({ code: 'tooLarge' })
    expect(openHardenedZip(oversizedBytes).entries).toHaveLength(2)
  })

  it('round-trips multi-arrangement charts.json manifests, preserves order/names/titles, handles AM1–AM3 edge cases, and redirects Backup Restore', async () => {
    const sameChart = '{title: Battle Belongs}\n{key: G}\n[G]When all I see'
    const batch = await batchFiles(
      [
        { id: '1', title: 'Battle Belongs' },
        { id: '2', title: 'Come... Holy Spirit' },
        { id: '3', title: 'Battle Belongs (Live Copy)' },
      ],
      [
        { songId: '1', name: 'Original', source: sameChart },
        { songId: '1', name: 'Original (copy)', source: sameChart },
        { songId: '2', name: 'Original', source: '{title: Come... Holy Spirit}\n[D]Come' },
        { songId: '3', name: 'Acoustic', source: sameChart },
      ],
      'chordpro',
      'Untitled',
    )
    const zipEntries = batchZipFiles(batch)
    expect(zipEntries.some((entry) => entry.name === 'charts.json')).toBe(true)
    const prepared = await zipFile('alabaster-charts-2026-12-08.zip', zipEntries)
    const bytes = new Uint8Array(await prepared.blob.arrayBuffer())

    // Backup restore calmly identifies exported chart ZIPs (chartsExport).
    await expect(parseBackupBytes(bytes)).rejects.toMatchObject({ code: 'chartsExport' })

    // Verify cached HardenedZipHandle loads JSZip only ONCE for charts.json + charts.
    const loadSpy = vi.spyOn(JSZip, 'loadAsync')
    const firstPick = await readFiles([file('alabaster-charts-2026-12-08.zip', bytes)])
    expect(loadSpy).toHaveBeenCalledTimes(1)
    loadSpy.mockRestore()

    // Zero rejected rows (charts.json silently consumed!), exact manifest order preserved (Original before copy),
    // and interior `...` dots in Come... Holy Spirit accepted cleanly (AM3).
    expect(firstPick.every((r) => r.kind === 'text')).toBe(true)
    const texts = firstPick.filter((r) => r.kind === 'text')
    expect(texts.map((r) => r.suggestedArrangementName)).toEqual([
      'Original',
      'Original (copy)',
      'Original',
      'Acoustic',
    ])
    expect(texts[0]?.groupKey).toBe(texts[1]?.groupKey)
    expect(texts[0]?.groupKey).not.toBe(texts[2]?.groupKey)

    // Picking the same ZIP a second time creates distinct groupKeys (never cross-linking!).
    const secondPick = await readFiles([file('alabaster-charts-2026-12-08.zip', bytes)])
    const secondFirst = secondPick.find((r) => r.kind === 'text')
    expect(secondFirst?.groupKey).not.toBe(texts[0]?.groupKey)

    // songTitleHint preserves duplicated library title across lyric/chord edits unless `{title}` changes (AM7).
    const t0 = texts[0]
    const t1 = texts[1]
    const t3 = texts[3]
    expect(t0).toBeDefined()
    expect(t1).toBeDefined()
    expect(t3).toBeDefined()
    if (t0 === undefined || t1 === undefined || t3 === undefined) return
    const dupCard = candidateFrom('d1', t3.name, t3.extension, t3.text, {
      sourceName: t3.sourceName,
      groupKey: t3.groupKey,
      suggestedArrangementName: t3.suggestedArrangementName,
      songTitleHint: t3.songTitleHint,
    })
    expect(describeCandidate(dupCard, 'Untitled').title).toBe('Battle Belongs (Live Copy)')
    dupCard.edited = '{title: Battle Belongs}\n{key: G}\n[A]Edited chord only'
    expect(describeCandidate(dupCard, 'Untitled').title).toBe('Battle Belongs (Live Copy)')
    dupCard.edited = '{title: Renamed Inside Chart}\n{key: G}\n[A]Edited title'
    expect(describeCandidate(dupCard, 'Untitled').title).toBe('Renamed Inside Chart')

    // 3-way resolveGroupDefaults (AM1 + AM2): none, unique (with identical-byte sibling!), and ambiguous.
    const cOrig = candidateFrom('c1', t0.name, t0.extension, t0.text, {
      sourceName: t0.sourceName,
      groupKey: t0.groupKey,
      suggestedArrangementName: 'Original',
      songTitleHint: 'Battle Belongs',
    })
    const cCopy = candidateFrom('c2', t1.name, t1.extension, t1.text, {
      sourceName: t1.sourceName,
      groupKey: t1.groupKey,
      suggestedArrangementName: 'Original (copy)',
      songTitleHint: 'Battle Belongs',
    })
    const dOrig = describeCandidate(cOrig, 'Untitled')
    const dCopy = describeCandidate(cCopy, 'Untitled')

    // (a) Empty songbook -> none: c1 = new, c2 = candidate:c1.
    const emptyIdx = duplicateIndex([], [])
    const noneRes = resolveGroupDefaults(
      [
        {
          candidate: cOrig,
          described: dOrig,
          duplicates: findDuplicates(dOrig, emptyIdx, [], 'c1'),
        },
        {
          candidate: cCopy,
          described: dCopy,
          duplicates: findDuplicates(dCopy, emptyIdx, [], 'c2'),
        },
      ],
      emptyIdx,
      new Set(),
    )
    expect(noneRes.matchKind).toBe('none')
    expect(noneRes.defaultsByKey.get('c1')).toEqual({ choice: 'new', target: null })
    expect(noneRes.defaultsByKey.get('c2')).toEqual({
      choice: 'arrangement',
      target: { kind: 'candidate', candidateKey: 'c1' },
    })

    // (b) Songbook holds Battle Belongs with ONLY Original -> unique: c1 skips, identical-byte c2 attaches to s1!
    const oneSongIdx = duplicateIndex(
      [{ id: 's1', title: 'Battle Belongs', alternateTitle: null }],
      [{ songId: 's1', name: 'Original', source: sameChart }],
    )
    const uniqueRes = resolveGroupDefaults(
      [
        {
          candidate: cOrig,
          described: dOrig,
          duplicates: findDuplicates(dOrig, oneSongIdx, [], 'c1'),
        },
        {
          candidate: cCopy,
          described: dCopy,
          duplicates: findDuplicates(dCopy, oneSongIdx, [], 'c2'),
        },
      ],
      oneSongIdx,
      new Set(['s1']),
    )
    expect(uniqueRes.matchKind).toBe('unique')
    expect(uniqueRes.defaultsByKey.get('c1')).toEqual({ choice: 'skip', target: null })
    expect(uniqueRes.defaultsByKey.get('c2')).toMatchObject({
      choice: 'arrangement',
      target: { kind: 'song', songId: 's1' },
      expectedMatchSources: [sameChart],
      expectedTitleKey: 'battle belongs',
    })

    // (c) Ambiguous: two songs hold sameChart, OR single song holds it under a different title -> conservative fallback!
    const twoSongsIdx = duplicateIndex(
      [
        { id: 's1', title: 'Battle Belongs', alternateTitle: null },
        { id: 's2', title: 'Battle Belongs', alternateTitle: null },
      ],
      [
        { songId: 's1', name: 'Original', source: sameChart },
        { songId: 's2', name: 'Original', source: sameChart },
      ],
    )
    const ambigRes = resolveGroupDefaults(
      [
        {
          candidate: cOrig,
          described: dOrig,
          duplicates: findDuplicates(dOrig, twoSongsIdx, [], 'c1'),
        },
        {
          candidate: cCopy,
          described: dCopy,
          duplicates: findDuplicates(dCopy, twoSongsIdx, [], 'c2'),
        },
      ],
      twoSongsIdx,
      new Set(['s1', 's2']),
    )
    expect(ambigRes.matchKind).toBe('ambiguous')
    expect(ambigRes.defaultsByKey.get('c1')?.target).toBeNull()
    expect(ambigRes.defaultsByKey.get('c2')?.target).toBeNull()

    const wrongTitleIdx = duplicateIndex(
      [{ id: 's9', title: 'Different Song Title', alternateTitle: null }],
      [{ songId: 's9', name: 'Original', source: sameChart }],
    )
    const wrongTitleRes = resolveGroupDefaults(
      [
        {
          candidate: cOrig,
          described: dOrig,
          duplicates: findDuplicates(dOrig, wrongTitleIdx, [], 'c1'),
        },
      ],
      wrongTitleIdx,
      new Set(['s9']),
    )
    expect(wrongTitleRes.matchKind).toBe('ambiguous')

    // Smart filename prefix stripping when no manifest is present (including Unicode İ <-> i̇ length changes).
    const looseSibling = candidateFrom(
      'l1',
      'Battle Belongs - Original (copy).chordpro',
      '.chordpro',
      sameChart,
    )
    looseSibling.choice = 'arrangement'
    expect(
      defaultArrangementNameOf(
        looseSibling,
        describeCandidate(looseSibling, 'Untitled'),
        { original: 'Original', imported: 'Imported' },
        'Battle Belongs',
      ),
    ).toBe('Original (copy)')
    const unicodeSibling = candidateFrom('l2', 'i\u0307 - Acoustic.chordpro', '.chordpro', '[G]Hi')
    unicodeSibling.choice = 'arrangement'
    expect(
      defaultArrangementNameOf(
        unicodeSibling,
        describeCandidate(unicodeSibling, 'Untitled'),
        { original: 'Original', imported: 'Imported' },
        'İ',
      ),
    ).toBe('Acoustic')
    // Target title priority beats shorter chart title prefix (`Grace - Live` over `Grace`).
    const multiDash = candidateFrom(
      'l3',
      'Grace - Live - Acoustic.chordpro',
      '.chordpro',
      '{title: Grace}\n[G]Hi',
    )
    multiDash.choice = 'arrangement'
    expect(
      defaultArrangementNameOf(
        multiDash,
        describeCandidate(multiDash, 'Untitled'),
        { original: 'Original', imported: 'Imported' },
        'Grace - Live',
      ),
    ).toBe('Acoustic')
    // Overlapping ` - - ` separator (`Grace -` target title).
    const overlapDash = candidateFrom(
      'l4',
      'Grace - - Acoustic.chordpro',
      '.chordpro',
      '{title: Grace -}\n[G]Hi',
    )
    overlapDash.choice = 'arrangement'
    expect(
      defaultArrangementNameOf(
        overlapDash,
        describeCandidate(overlapDash, 'Untitled'),
        { original: 'Original', imported: 'Imported' },
        'Grace -',
      ),
    ).toBe('Acoustic')

    // resolveGroupDefaults emits expectedUnmatchedSources (including removed evidence with no hits).
    const cNewBridge = candidateFrom(
      'c3',
      'Battle Belongs - Bridge.chordpro',
      '.chordpro',
      '{title: Battle Belongs}\n[A]Bridge',
      {
        groupKey: 'g-unmatched',
        suggestedArrangementName: 'Bridge',
        songTitleHint: 'Battle Belongs',
      },
    )
    const dBridge = describeCandidate(cNewBridge, 'Untitled')
    const withRemovedUnmatched = resolveGroupDefaults(
      [
        {
          candidate: cNewBridge,
          described: dBridge,
          duplicates: findDuplicates(dBridge, oneSongIdx, [], 'c3'),
        },
      ],
      oneSongIdx,
      new Set(['s1']),
      [
        {
          source: sameChart,
          suggestedArrangementName: 'Original',
          songTitleHint: 'Battle Belongs',
        },
        {
          source: '[D]Removed unmatched skipped card',
          suggestedArrangementName: 'Skipped Solo',
          songTitleHint: 'Battle Belongs',
        },
      ],
    )
    expect(withRemovedUnmatched.matchKind).toBe('unique')
    expect(withRemovedUnmatched.defaultsByKey.get('c3')).toMatchObject({
      choice: 'arrangement',
      target: { kind: 'song', songId: 's1' },
      expectedMatchSources: [sameChart],
      expectedUnmatchedSources: [dBridge.source, '[D]Removed unmatched skipped card'],
    })

    // Manifest failure & partial-group edge cases:
    // (1) Foreign charts.json -> ordinary type rejection.
    const foreignZip = await buildHardenedZipBlob([
      { name: 'charts.json', text: JSON.stringify({ other: true }) },
      { name: 'a.chordpro', text: '[G]A' },
    ])
    const foreignRes = await readFiles([
      file('foreign.zip', new Uint8Array(await foreignZip.arrayBuffer())),
    ])
    expect(foreignRes).toContainEqual({
      kind: 'rejected',
      name: 'foreign.zip / charts.json',
      reason: 'type',
    })

    // (2) Future schemaVersion -> chartsManifestVersion notice (using ZIP name) + ungrouped chart.
    const futureZip = await buildHardenedZipBlob([
      {
        name: 'charts.json',
        text: JSON.stringify({ format: 'alabaster-charts', schemaVersion: 99, entries: [] }),
      },
      { name: 'a.chordpro', text: '[G]A' },
    ])
    const futureRes = await readFiles([
      file('future.zip', new Uint8Array(await futureZip.arrayBuffer())),
    ])
    expect(futureRes).toContainEqual({
      kind: 'rejected',
      name: 'future.zip',
      reason: 'chartsManifestVersion',
    })
    expect(futureRes.some((r) => r.kind === 'text' && r.groupKey === undefined)).toBe(true)

    // (3) Manifest referencing a missing file -> chartsManifest notice + ungrouped chart.
    const missingRefZip = await buildHardenedZipBlob([
      {
        name: 'charts.json',
        text: JSON.stringify({
          format: 'alabaster-charts',
          schemaVersion: 1,
          kind: 'chordpro',
          entries: [
            {
              file: 'missing.chordpro',
              songIndex: 0,
              songTitle: 'Missing',
              arrangementName: 'Original',
            },
          ],
        }),
      },
      { name: 'a.chordpro', text: '[G]A' },
    ])
    const missingRefRes = await readFiles([
      file('badref.zip', new Uint8Array(await missingRefZip.arrayBuffer())),
    ])
    expect(missingRefRes).toContainEqual({
      kind: 'rejected',
      name: 'badref.zip',
      reason: 'chartsManifest',
    })

    // (4) Manifest-only ZIP -> zipEmpty.
    const onlyManifestZip = await buildHardenedZipBlob([
      {
        name: 'charts.json',
        text: JSON.stringify({
          format: 'alabaster-charts',
          schemaVersion: 1,
          kind: 'chordpro',
          entries: [
            { file: 'a.chordpro', songIndex: 0, songTitle: 'A', arrangementName: 'Original' },
          ],
        }),
      },
    ])
    const onlyManifestRes = await readFiles([
      file('only.zip', new Uint8Array(await onlyManifestZip.arrayBuffer())),
    ])
    expect(onlyManifestRes).toEqual([{ kind: 'rejected', name: 'only.zip', reason: 'zipEmpty' }])

    // (5) Partial group under maxItems=1 defers entire 2-chart group intact as tooMany, accepts Come... Holy Spirit (1-chart group), and rejects the 4th chart as tooMany (3 total tooMany).
    const deferred = await readFiles([file('alabaster-charts-2026-12-08.zip', bytes)], {
      maxItems: 1,
    })
    expect(deferred.filter((r) => r.kind === 'rejected' && r.reason === 'tooMany')).toHaveLength(3)
    expect(deferred.filter((r) => r.kind === 'text')).toHaveLength(1) // Come... Holy Spirit (1-chart group) fits!

    // (6) Multi-chart group with one empty sibling strips groupKey from survivor.
    const brokenSiblingBatch = await batchFiles(
      [{ id: '1', title: 'Broken Pair' }],
      [
        { songId: '1', name: 'Original', source: '' },
        { songId: '1', name: 'Acoustic', source: '{title: Broken Pair}\n[G]Good' },
      ],
      'chordpro',
      'Untitled',
    )
    const brokenSiblingZip = await zipFile('broken-pair.zip', batchZipFiles(brokenSiblingBatch))
    const brokenSiblingRes = await readFiles([
      file('broken-pair.zip', new Uint8Array(await brokenSiblingZip.blob.arrayBuffer())),
    ])
    const survivor = brokenSiblingRes.find((r) => r.kind === 'text')
    expect(survivor?.kind).toBe('text')
    if (survivor?.kind === 'text') {
      expect(survivor.groupKey).toBeUndefined()
      expect(survivor.suggestedArrangementName).toBe('Acoustic')
    }
  })

  it('validates AM6 body/char limits, parseChartsManifest edge cases, and Backup Restore >64 KiB charts.json redirect', async () => {
    // 1. AM6: JSON-escaped quotes/newlines exceeding 65,536 bytes even when raw bytes <= MAX_SOURCE_BYTES.
    const escapedOver = '"'.repeat(33_000)
    expect(new TextEncoder().encode(escapedOver).byteLength).toBeLessThan(MAX_SOURCE_BYTES)
    expect(arrangementBodyFits('Original', escapedOver)).toBe(false)
    const escapedCard = candidateFrom('e1', 'big.chordpro', '.chordpro', escapedOver)
    expect(describeCandidate(escapedCard, 'Untitled').tooLarge).toBe(true)

    // 2. AM6 (Sol NB2): 60,001-char ASCII chart exceeds LIMITS.chartSource (60,000).
    const overChars = 'a'.repeat(60_001)
    expect(arrangementBodyFits('Original', overChars)).toBe(false)
    const overCharCard = candidateFrom('e2', 'chars.chordpro', '.chordpro', overChars)
    expect(describeCandidate(overCharCard, 'Untitled').tooLarge).toBe(true)

    // 3. AM6: long typed arrangement name tipping a near-limit JSON-escaped chart over MAX_BODY_BYTES.
    const nearBody = '"'.repeat(32_680)
    expect(arrangementBodyFits('A', nearBody)).toBe(true)
    expect(arrangementBodyFits('A'.repeat(120), nearBody)).toBe(false)

    // 4. parseChartsManifest: BOM tolerance, duplicate/case-colliding files, conflicting songTitle, traversal/slash rejection.
    const validJson = JSON.stringify({
      format: 'alabaster-charts',
      schemaVersion: 1,
      kind: 'chordpro',
      entries: [{ file: 'a.chordpro', songIndex: 0, songTitle: 'A', arrangementName: 'Original' }],
    })
    expect(parseChartsManifest(`\uFEFF${validJson}`).kind).toBe('ok')
    expect(
      parseChartsManifest(
        JSON.stringify({
          format: 'alabaster-charts',
          schemaVersion: 1,
          kind: 'chordpro',
          entries: [
            { file: 'A.chordpro', songIndex: 0, songTitle: 'A', arrangementName: 'Original' },
            { file: 'a.chordpro', songIndex: 0, songTitle: 'A', arrangementName: 'Acoustic' },
          ],
        }),
      ).kind,
    ).toBe('invalid')
    expect(
      parseChartsManifest(
        JSON.stringify({
          format: 'alabaster-charts',
          schemaVersion: 1,
          kind: 'chordpro',
          entries: [
            { file: 'a.chordpro', songIndex: 0, songTitle: 'A', arrangementName: 'Original' },
            { file: 'b.chordpro', songIndex: 0, songTitle: 'B', arrangementName: 'Acoustic' },
          ],
        }),
      ).kind,
    ).toBe('invalid')
    for (const badFile of ['..', '.', 'dir/a.chordpro', 'a\\b.chordpro']) {
      expect(
        parseChartsManifest(
          JSON.stringify({
            format: 'alabaster-charts',
            schemaVersion: 1,
            kind: 'chordpro',
            entries: [{ file: badFile, songIndex: 0, songTitle: 'A', arrangementName: 'Original' }],
          }),
        ).kind,
      ).toBe('invalid')
    }

    // 5. Sol NB1: Backup Restore still redirects charts.json > 64 KiB as chartsExport (not tooLarge).
    const bigManifestZip = await buildHardenedZipBlob([
      {
        name: 'charts.json',
        text: JSON.stringify({
          format: 'alabaster-charts',
          schemaVersion: 1,
          kind: 'chordpro',
          entries: Array.from({ length: 700 }, (_, i) => ({
            file: `song-${i}.chordpro`,
            songIndex: i,
            songTitle: `Song Title Number ${i} With Extra Length`,
            arrangementName: 'Original Arrangement',
          })),
        }),
      },
    ])
    const bigManifestBytes = new Uint8Array(await bigManifestZip.arrayBuffer())
    await expect(parseBackupBytes(bigManifestBytes)).rejects.toMatchObject({ code: 'chartsExport' })
  })
})

describe('OnSong bracketed Key: [X] normalization (Milestone D AM2)', () => {
  it('accepts valid single-bracketed keys including unicode accidentals and internal spacing', () => {
    const valid: readonly (readonly [string, string])[] = [
      ['G', 'G'],
      ['[G]', 'G'],
      ['[ G ]', 'G'],
      ['[G] ', 'G'],
      ['[Dm]', 'Dm'],
      ['[F#m]', 'F#m'],
      ['[F♯m]', 'F♯m'],
      ['[Bb m]', 'Bb m'],
      ['[E♭ minor]', 'E♭ minor'],
    ]
    for (const [input, expected] of valid) {
      expect(normalizeOnSongKeyValue(input)).toBe(expected)
      const text = `Title: Be Thou My Vision\nKey: ${input}\n\n[G]Be Thou my vision`
      expect(detectFormat(text, '.onsong')).toBe('onsong')
      const out = convert(text, 'onsong', { extension: '.onsong' })
      expect(out.source).toContain(`{key: ${expected}}`)
      expect(out.flags).toEqual([])
    }
  })

  it('rejects false-positive bracketed lyrics and malformed key headers with headerValue', () => {
    const invalid = [
      '[of my heart]',
      '[G] major lift',
      'of [G]',
      '[G][C]',
      '[[G]]',
      '[G',
      '[]',
      '[   ]',
    ]
    for (const bad of invalid) {
      expect(normalizeOnSongKeyValue(bad)).toBeNull()
      const text = `Title: Sample Hymn\nKey: ${bad}\n\n[G]Sing praise`
      const out = convert(text, 'onsong', { extension: '.onsong' })
      expect(out.source).not.toContain('{key:')
      expect(out.source).toContain(`Key: ${bad}`)
      expect(out.flags).toContainEqual({ line: 2, code: 'headerValue' })
    }
  })

  it('never strips brackets from body lines or other headers, and pins .txt detection side effect', () => {
    const onsong = `Title: [G] Is In Title\nKey: [D]\n\nVerse 1:\n[D]Come Thou Fount\nKey: [G] stays literal in body`
    const out = convert(onsong, 'onsong', { extension: '.onsong' })
    expect(out.source).toContain('{title: [G] Is In Title}')
    expect(out.source).toContain('{key: D}')
    expect(out.source).toContain('Key: [G] stays literal in body')

    // A .txt file with Key: [G] and inline chords is now recognised as OnSong rather than ChordPro.
    const txtWithBracketKey = `Key: [G]\n\n[G]Amazing [C]grace`
    expect(detectFormat(txtWithBracketKey, '.txt')).toBe('onsong')
  })
})

describe('Slice E7 importer upgrades (UTF-16, {new_song} split, HTML entity cleanup)', () => {
  const encodeUtf16 = (text: string, endian: 'le' | 'be', bom: boolean): Uint8Array => {
    const out = new Uint8Array((bom ? 2 : 0) + text.length * 2)
    let offset = 0
    if (bom) {
      out[0] = endian === 'le' ? 0xff : 0xfe
      out[1] = endian === 'le' ? 0xfe : 0xff
      offset = 2
    }
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i)
      if (endian === 'le') {
        out[offset + i * 2] = code & 0xff
        out[offset + i * 2 + 1] = code >> 8
      } else {
        out[offset + i * 2] = code >> 8
        out[offset + i * 2 + 1] = code & 0xff
      }
    }
    return out
  }

  it('decodes UTF-16 LE/BE with BOM and clean BOM-less UTF-16 while still rejecting binary blobs', async () => {
    const sample = '{title: Morning}\n[G]Light'
    const results = await readFiles([
      file('le-bom.cho', encodeUtf16(sample, 'le', true)),
      file('be-bom.cho', encodeUtf16(sample, 'be', true)),
      file('le-nobom.txt', encodeUtf16(sample, 'le', false)),
      file(
        'binary.txt',
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
      ),
    ])

    expect(results[0]).toMatchObject({ kind: 'text', text: sample })
    expect(results[1]).toMatchObject({ kind: 'text', text: sample })
    expect(results[2]).toMatchObject({ kind: 'text', text: sample })
    expect(results[3]).toEqual({ kind: 'rejected', name: 'binary.txt', reason: 'unreadable' })
  })

  it('splits {new_song}/{ns} multi-song loose files and non-manifest ZIP entries without double-counting slots', async () => {
    const songbook = [
      '{new_song}',
      '{title: First Song}',
      '[G]Line one',
      '{ns}',
      '# {new_song} inside comment stays intact',
      '{title: Second Song}',
      '{start_of_tab}',
      '{new_song} inside literal tab stays intact',
      '{end_of_tab}',
      '[C]Line two',
      '{new_song}',
      '   ',
    ].join('\n')

    const loose = await readFiles([file('book.cho', songbook)])
    expect(loose).toHaveLength(2)
    expect(loose[0]).toMatchObject({ kind: 'text', name: 'book.cho (#1)' })
    expect(loose[1]).toMatchObject({ kind: 'text', name: 'book.cho (#2)' })
    if (loose[1]?.kind === 'text') {
      expect(loose[1].text).toContain('# {new_song} inside comment stays intact')
      expect(loose[1].text).toContain('{new_song} inside literal tab stays intact')
    }

    // Empty-only `{new_song}` input rejects cleanly as empty.
    const emptyOnly = await readFiles([file('markers.cho', '{new_song}\n\n{ns}\n')])
    expect(emptyOnly).toEqual([{ kind: 'rejected', name: 'markers.cho', reason: 'empty' }])

    // Non-manifest ZIP entry > MAX_SOURCE_BYTES (2 songs of ~40 KB each) succeeds under 256 KiB cap
    // and consumes exact per-segment slots without double-counting.
    const partA = `{title: Big A}\n${'a'.repeat(40_000)}`
    const partB = `{title: Big B}\n${'b'.repeat(40_000)}`
    const zipBlob = await buildHardenedZipBlob([
      { name: 'book.cho', text: `${partA}\n{new_song}\n${partB}` },
      { name: 'extra.cho', text: '{title: Extra}\n[G]Hi' },
    ])
    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer())
    const zipResults = await readFiles([file('bundle.zip', zipBytes)], { maxItems: 2 })
    const texts = zipResults.filter((r) => r.kind === 'text')
    const rejected = zipResults.filter((r) => r.kind === 'rejected')
    expect(texts).toHaveLength(2)
    expect(rejected).toEqual([
      { kind: 'rejected', name: 'bundle.zip / extra.cho', reason: 'tooMany' },
    ])
  })

  it('cleans HTML entities in a single pass, leaves CR/LF and ChordPro brackets undecoded, and skips charts.json round-trips', () => {
    const raw =
      '{title: Lord &amp; King}\n' +
      '{artist: Canci&oacute;n &amp;lt;Test}\n' +
      '[G]I&#39;m here&#146;s F&#35;m &#10; &#123;safe&#125; &#91;C&#93;\n' +
      '  &#35; Keep lyric line visible\n'

    const converted = convert(raw, 'chordpro')
    expect(converted.source).toContain('{title: Lord & King}')
    expect(converted.source).toContain('{artist: Canción &lt;Test}')
    expect(converted.source).toContain("[G]I'm here’s F#m &#10; &#123;safe&#125; &#91;C&#93;")
    expect(converted.source).toContain('  &#35; Keep lyric line visible')
    expect(converted.flags).toContainEqual({ line: 1, code: 'entitiesCleaned' })

    // Clean ChordPro remains untouched with zero entitiesCleaned flag.
    const clean = '{title: Clean}\n[G]Grace'
    const cleanOut = convert(clean, 'chordpro')
    expect(cleanOut.source).toBe(clean)
    expect(cleanOut.flags).toEqual([])

    // `charts.json` manifest round-trips stay byte-for-byte untouched.
    const manifestCandidate = candidateFrom(
      'k1',
      'export.zip / song.cho',
      '.cho',
      '{title: A &amp; B}\n[G]Hi',
      { groupKey: 'g1' },
    )
    const desc = describeCandidate(manifestCandidate, 'Untitled')
    expect(desc.source).toBe('{title: A &amp; B}\n[G]Hi')
    expect(desc.flags).toEqual([])
  })
})
