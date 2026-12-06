import { describe, expect, it } from 'vitest'

import { parseChart } from '@/music'
import { convert } from '@/import/convert'
import { classifyLine, detectFormat } from '@/import/detect'
import { decodeText, readFiles, stemOf } from '@/import/read-files'
import {
  candidateFrom,
  defaultChoice,
  describe as describeCandidate,
  duplicateIndex,
  findDuplicates,
  importItem,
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
      file('utf16.txt', new Uint8Array([0xff, 0xfe, 0x41, 0x00])),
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
    candidate.target = 's1'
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
